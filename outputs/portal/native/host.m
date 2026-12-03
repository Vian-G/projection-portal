#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <WebKit/WebKit.h>
#include <signal.h>

static NSData *JSONData(id value) {
    return [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
}
static NSString *JSON(id value) {
    return [[NSString alloc] initWithData:JSONData(value) encoding:NSUTF8StringEncoding];
}
static void Print(NSString *label, NSString *value) {
    fprintf(stdout, "%s %s\n", label.UTF8String, value.UTF8String);
    fflush(stdout);
}

@interface ProjectorWindow : NSWindow
@end
@implementation ProjectorWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
@end

@interface PortalHost : NSObject <NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate>
@property NSString *root;
@property NSString *display;
@property NSString *calibrationPath;
@property NSDictionary *calibration;
@property NSWindow *projector;
@property NSWindow *control;
@property WKWebView *portalView;
@property WKWebView *controlView;
@property NSTask *camera;
@property NSFileHandle *cameraInput;
@property NSMutableData *cameraBuffer;
@property CGDirectDisplayID displayID;
@property CGDisplayModeRef originalMode;
@property BOOL simulated;
@property BOOL benchmark;
@property BOOL useSudo;
@property BOOL preferredMode;
@property BOOL terminating;
@property BOOL pendingAutoFit;
@property BOOL setupReady;
@property dispatch_source_t measureSignal;
@property dispatch_source_t darkSignal;
@end

@implementation PortalHost

- (NSScreen *)projectorScreen {
    for (NSScreen *screen in NSScreen.screens) {
        NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
        if (!CGDisplayIsBuiltin(number.unsignedIntValue) && !CGDisplayIsInMirrorSet(number.unsignedIntValue)) {
            self.displayID = number.unsignedIntValue;
            return screen;
        }
    }
    return nil;
}

- (void)chooseMode {
    CGDisplayModeRef original = CGDisplayCopyDisplayMode(self.displayID);
    if (!original) return;
    CFArrayRef modes = CGDisplayCopyAllDisplayModes(self.displayID, NULL);
    CGDisplayModeRef selected = NULL;
    for (CFIndex i = 0; modes && i < CFArrayGetCount(modes); i++) {
        CGDisplayModeRef mode = (CGDisplayModeRef)CFArrayGetValueAtIndex(modes, i);
        double hz = CGDisplayModeGetRefreshRate(mode);
        if (hz < 59.5 || hz > 60.5) continue;
        size_t width = CGDisplayModeGetPixelWidth(mode), height = CGDisplayModeGetPixelHeight(mode);
        if (width == 1280 && height == 720) { selected = mode; break; }
        if (width == 1920 && height == 1080) selected = mode;
    }
    if (selected && CGDisplayModeGetIODisplayModeID(selected) != CGDisplayModeGetIODisplayModeID(original)) {
        CGDisplayConfigRef config = NULL;
        if (CGBeginDisplayConfiguration(&config) == kCGErrorSuccess) {
            if (CGConfigureDisplayWithDisplayMode(config, self.displayID, selected, NULL) != kCGErrorSuccess) {
                CGCancelDisplayConfiguration(config);
            } else if (CGCompleteDisplayConfiguration(config, kCGConfigureForSession) == kCGErrorSuccess) {
                self.originalMode = original;
                original = NULL;
            }
        }
    }
    if (modes) CFRelease(modes);
    if (original) CGDisplayModeRelease(original);
}

- (dispatch_source_t)listenForSignal:(int)number event:(NSString *)event {
    signal(number, SIG_IGN);
    dispatch_source_t source = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, number, 0,
                                                       dispatch_get_main_queue());
    __weak typeof(self) owner = self;
    dispatch_source_set_event_handler(source, ^{ [owner send:event to:owner.portalView]; });
    dispatch_resume(source);
    return source;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.measureSignal = [self listenForSignal:SIGUSR1 event:@"{\"type\":\"measure\"}"];
    self.darkSignal = [self listenForSignal:SIGUSR2 event:@"{\"type\":\"dark\"}"];
    if (self.benchmark) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 32 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            Print(@"error", @"No renderer report within 32 seconds.");
            [NSApp terminate:nil];
        });
    }
    NSScreen *screen = self.benchmark && [NSProcessInfo.processInfo.arguments containsObject:@"--internal"]
        ? NSScreen.screens.firstObject : [self projectorScreen];
    if (!screen) {
        fprintf(stderr, "No active extended HDMI display. Power the projector on, select HDMI, and disable display mirroring.\n");
        [NSApp terminate:nil];
        return;
    }
    NSNumber *display = screen.deviceDescription[@"NSScreenNumber"];
    self.displayID = display.unsignedIntValue;
    if (!self.preferredMode || CGDisplayIsBuiltin(self.displayID)) {
        [self showPortalOn:screen];
        return;
    }
    [self chooseMode];
    // Wait for AppKit to observe the new coordinate space before placing the fullscreen window.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 600 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        NSScreen *screen = [self projectorScreen];
        if (screen) [self showPortalOn:screen];
        else [NSApp terminate:nil];
    });
}

- (void)showPortalOn:(NSScreen *)screen {
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(self.displayID);
    self.display = [NSString stringWithFormat:@"%08x-%08x-%zux%zu-%.2f",
        CGDisplayVendorNumber(self.displayID), CGDisplayModelNumber(self.displayID),
        mode ? CGDisplayModeGetPixelWidth(mode) : (size_t)screen.frame.size.width,
        mode ? CGDisplayModeGetPixelHeight(mode) : (size_t)screen.frame.size.height,
        mode ? CGDisplayModeGetRefreshRate(mode) : 0];
    if (mode) CGDisplayModeRelease(mode);
    self.calibrationPath = [self.root stringByAppendingPathComponent:@"calibration.json"];
    NSData *saved = [NSData dataWithContentsOfFile:self.calibrationPath];
    if (saved) {
        id candidate = [NSJSONSerialization JSONObjectWithData:saved options:0 error:nil];
        if ([candidate isKindOfClass:NSDictionary.class] && [candidate[@"display"] isEqual:self.display])
            self.calibration = candidate;
    }
    self.projector = [[ProjectorWindow alloc] initWithContentRect:screen.frame styleMask:NSWindowStyleMaskBorderless
                          backing:NSBackingStoreBuffered defer:NO];
    self.projector.releasedWhenClosed = NO;
    self.projector.level = NSMainMenuWindowLevel + 1;
    self.projector.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
                                      | NSWindowCollectionBehaviorFullScreenAuxiliary;
    self.projector.backgroundColor = NSColor.blackColor;
    self.portalView = [self webViewForSetup:NO];
    self.projector.contentView = self.portalView;
    self.projector.delegate = self;
    [self.projector setFrame:screen.frame display:YES];
    [self.projector makeKeyAndOrderFront:nil];
    [self.projector makeFirstResponder:self.portalView];
    [NSApp activateIgnoringOtherApps:YES];
    Print(@"display", [NSString stringWithFormat:@"%@ %@ window=%@", screen.localizedName, self.display, NSStringFromRect(screen.frame)]);
}

- (WKWebView *)webViewForSetup:(BOOL)setup {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    [config.userContentController addScriptMessageHandler:self name:@"portal"];
    NSMutableDictionary *state = [@{@"setup": @(setup), @"simulated": @(self.simulated),
        @"benchmark": @(self.benchmark), @"display": self.display} mutableCopy];
    if (self.calibration) state[@"calibration"] = self.calibration;
    NSString *source = [@"window.portal = " stringByAppendingString:JSON(state)];
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:source
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    WKWebView *web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    web.navigationDelegate = self;
    NSURL *directory = [NSURL fileURLWithPath:[self.root stringByAppendingPathComponent:@"web"] isDirectory:YES];
    [web loadFileURL:[directory URLByAppendingPathComponent:@"index.html"] allowingReadAccessToURL:directory];
    return web;
}

- (void)send:(NSString *)json to:(WKWebView *)view {
    if (!view || !json) return;
    [view evaluateJavaScript:[NSString stringWithFormat:@"window.portalEvent && window.portalEvent(%@); null;", json]
          completionHandler:nil];
}

- (void)openSetup {
    if (!self.control) {
        NSScreen *screen = nil;
        for (NSScreen *item in NSScreen.screens) {
            if (CGDisplayIsBuiltin([item.deviceDescription[@"NSScreenNumber"] unsignedIntValue])) {
                screen = item;
                break;
            }
        }
        NSRect bounds = (screen ?: NSScreen.mainScreen).visibleFrame;
        NSRect rect = NSMakeRect(NSMidX(bounds) - 510, NSMidY(bounds) - 370, 1020, 740);
        self.control = [[NSWindow alloc] initWithContentRect:rect
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
            backing:NSBackingStoreBuffered defer:NO];
        self.control.releasedWhenClosed = NO;
        self.control.title = @"Projection Portal Calibration";
        self.control.delegate = self;
        self.controlView = [self webViewForSetup:YES];
        self.control.contentView = self.controlView;
    }
    [self send:@"{\"type\":\"mode\",\"setup\":true}" to:self.portalView];
    [self.control makeKeyAndOrderFront:nil];
}

- (void)requestAutoFit {
    self.pendingAutoFit = YES;
    [self openSetup];
    if (self.setupReady) {
        self.pendingAutoFit = NO;
        [self send:JSON(@{@"type": @"auto-fit"}) to:self.controlView];
    }
}

- (void)showCameraError:(NSString *)message {
    [self send:JSON(@{@"type": @"camera-error", @"message": message}) to:self.portalView];
    [self send:JSON(@{@"type": @"capture-error", @"message": message}) to:self.controlView];
}

- (void)readCamera:(NSData *)data {
    [self.cameraBuffer appendData:data];
    const uint8_t *bytes = self.cameraBuffer.bytes;
    size_t start = 0;
    NSString *latestPose = nil;
    for (size_t i = 0; i < self.cameraBuffer.length; i++) {
        if (bytes[i] != '\n') continue;
        NSData *line = [NSData dataWithBytes:bytes + start length:i - start];
        NSString *json = [[NSString alloc] initWithData:line encoding:NSUTF8StringEncoding];
        start = i + 1;
        if ([json hasPrefix:@"{\"type\":\"pose\""]) { latestPose = json; continue; }
        NSDictionary *event = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
        NSString *type = event[@"type"];
        if ([type isEqual:@"camera"]) {
            Print(@"camera", json);
            [self send:json to:self.portalView];
        } else if ([type isEqual:@"camera-error"]) {
            [self send:json to:self.portalView];
        } else if ([type isEqual:@"wall"] || [type isEqual:@"capture-error"]) {
            [self send:json to:self.controlView];
        }
    }
    if (start) [self.cameraBuffer replaceBytesInRange:NSMakeRange(0, start) withBytes:NULL length:0];
    if (latestPose) [self send:latestPose to:self.portalView];
}

- (BOOL)startCamera {
    if (self.camera.running) return YES;
    NSString *binary = [self.root stringByAppendingPathComponent:@"bin/portal-depth"];
    NSPipe *output = [NSPipe pipe];
    NSPipe *input = [NSPipe pipe];
    NSTask *camera = [NSTask new];
    camera.executableURL = [NSURL fileURLWithPath:self.useSudo ? @"/usr/bin/sudo" : binary];
    NSArray *cameraOptions = @[@"--calibration", self.calibrationPath];
    camera.arguments = self.useSudo ? [@[@"-n", binary] arrayByAddingObjectsFromArray:cameraOptions] : cameraOptions;
    camera.standardInput = input;
    camera.standardOutput = output;
    self.camera = camera;
    self.cameraInput = input.fileHandleForWriting;
    self.cameraBuffer = [NSMutableData data];
    __weak typeof(self) owner = self;
    output.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *data = handle.availableData;
        if (!data.length) { handle.readabilityHandler = nil; return; }
        dispatch_async(dispatch_get_main_queue(), ^{ [owner readCamera:data]; });
    };
    camera.terminationHandler = ^(NSTask *task) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (owner.terminating || task != owner.camera) return;
            [owner showCameraError:@"D435 capture stopped. See Terminal for the USB error."];
        });
    };
    NSError *error = nil;
    if (![camera launchAndReturnError:&error]) {
        [self showCameraError:error.localizedDescription];
        return NO;
    }
    return YES;
}

- (void)cameraCommand:(const char *)command {
    if (![self startCamera]) return;
    @try {
        [self.cameraInput writeData:[NSData dataWithBytes:command length:1]];
    } @catch (NSException *exception) {
        [self showCameraError:exception.reason];
    }
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![message.body isKindOfClass:NSDictionary.class] || !message.frameInfo.mainFrame) return;
    NSDictionary *body = message.body;
    NSString *action = body[@"action"];
    id data = body[@"data"];
    if ([action isEqual:@"ready"]) {
        Print(@"renderer", JSON(data));
        if (!self.simulated) [self startCamera];
        if ([NSProcessInfo.processInfo.arguments containsObject:@"--auto-fit"])
            [self requestAutoFit];
        else if ([NSProcessInfo.processInfo.arguments containsObject:@"--calibrate"])
            [self openSetup];
    } else if ([action isEqual:@"error"]) {
        Print(@"error", data);
        if (self.benchmark) [NSApp terminate:nil];
    } else if ([action isEqual:@"report"]) {
        Print(@"measurement", JSON(data));
        if (self.benchmark) [NSApp terminate:nil];
    } else if ([action isEqual:@"setup"]) {
        [self openSetup];
    } else if ([action isEqual:@"auto-fit"]) {
        [self requestAutoFit];
    } else if ([action isEqual:@"setup-ready"] && message.webView == self.controlView) {
        self.setupReady = YES;
        if (self.pendingAutoFit) {
            self.pendingAutoFit = NO;
            [self send:JSON(@{@"type": @"auto-fit"}) to:self.controlView];
        }
    } else if ([action isEqual:@"pattern"] && message.webView == self.controlView) {
        if ([@[@"blank", @"filled", @"border"] containsObject:data])
            [self send:JSON(@{@"type": @"pattern", @"value": data}) to:self.portalView];
    } else if ([action isEqual:@"auto-fit-error"]) {
        Print(@"auto-fit error", data);
    } else if ([action isEqual:@"capture"]) {
        [self cameraCommand:"c"];
    } else if ([action isEqual:@"background"]) {
        [self cameraCommand:"b"];
    } else if (([action isEqual:@"save"] || [action isEqual:@"auto-fit-save"]) && message.webView == self.controlView) {
        NSError *error = nil;
        if (![JSONData(data) writeToFile:self.calibrationPath options:NSDataWritingAtomic error:&error]) {
            [self send:JSON(@{@"type": @"capture-error", @"message": error.localizedDescription ?: @"Could not save calibration"})
                     to:self.controlView];
            return;
        }
        self.calibration = data;
        [self send:JSON(@{@"type": @"calibration", @"value": data}) to:self.portalView];
        [self.control close];
        [self cameraCommand:"b"];
        Print(@"calibration", JSON(data));
    } else if ([action isEqual:@"quit"]) {
        [NSApp terminate:nil];
    }
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object == self.projector) [NSApp terminate:nil];
    if (notification.object == self.control) {
        self.pendingAutoFit = NO;
        self.setupReady = NO;
        [self.controlView.configuration.userContentController
            removeScriptMessageHandlerForName:@"portal"];
        self.controlView = nil;
        self.control = nil;
        [self send:@"{\"type\":\"mode\",\"setup\":false}" to:self.portalView];
        [self.projector makeKeyAndOrderFront:nil];
        [self.projector makeFirstResponder:self.portalView];
    }
}

- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    Print(@"navigation error", error.localizedDescription);
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    self.terminating = YES;
    if (self.camera.running) {
        @try { [self.cameraInput writeData:[NSData dataWithBytes:"q" length:1]]; }
        @catch (NSException *exception) {}
    }
    if (self.originalMode) {
        CGDisplaySetDisplayMode(self.displayID, self.originalMode, NULL);
        CGDisplayModeRelease(self.originalMode);
    }
}
@end

int main(void) {
    @autoreleasepool {
        signal(SIGPIPE, SIG_IGN);
        NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
        NSDictionary *env = NSProcessInfo.processInfo.environment;
        PortalHost *host = [PortalHost new];
        host.root = env[@"PORTAL_ROOT"];
        if (!host.root) {
            fprintf(stderr, "Start the portal with launch.command.\n");
            return 2;
        }
        host.simulated = [args containsObject:@"--simulate"];
        host.benchmark = [args containsObject:@"--benchmark"];
        host.preferredMode = ![args containsObject:@"--current-mode"];
        host.useSudo = [env[@"PORTAL_USE_SUDO"] isEqualToString:@"1"];
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSApp.delegate = host;
        [NSApp run];
    }
    return 0;
}
