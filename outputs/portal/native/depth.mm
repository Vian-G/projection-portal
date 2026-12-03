// Depth capture follows librealsense's rs-depth/rs-hello-realsense examples.
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#include <librealsense2/rs.hpp>
#include <librealsense2/rsutil.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <poll.h>
#include <signal.h>
#include <unistd.h>
#include <vector>

extern "C" {
struct DepthTracker;
struct Head { float x, y, depth_mm; };
DepthTracker *tracker_create(size_t width, size_t height);
void tracker_destroy(DepthTracker *);
bool tracker_head(DepthTracker *, const uint16_t *, const uint16_t *, Head *);
}

namespace {
using Point = std::array<float, 3>;
using Clock = std::chrono::steady_clock;
constexpr int rayCols = 33;
constexpr int rayRows = 19;
constexpr uint16_t foregroundGapMm = 140;
volatile sig_atomic_t running = true;
void stop(int) { running = false; }

double epochMs() {
    return std::chrono::duration<double, std::milli>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

double since(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

struct Format { int width, height, fps, colorWidth = 0, colorHeight = 0; };

rs2::pipeline_profile start(rs2::pipeline &pipe, const Format &format) {
    rs2::config options;
    options.enable_stream(RS2_STREAM_DEPTH, format.width, format.height, RS2_FORMAT_Z16, format.fps);
    if (format.colorWidth) {
        options.enable_stream(RS2_STREAM_COLOR, format.colorWidth, format.colorHeight, RS2_FORMAT_RGB8, 30);
    }
    auto profile = pipe.start(options);
    try {
        for (auto &&sensor : profile.get_device().query_sensors()) {
            if (!sensor.is<rs2::depth_sensor>()) continue;
            if (sensor.supports(RS2_OPTION_EMITTER_ENABLED)
                && sensor.get_option(RS2_OPTION_EMITTER_ENABLED) != 1) {
                sensor.set_option(RS2_OPTION_EMITTER_ENABLED, 1);
            }
            if (sensor.supports(RS2_OPTION_GLOBAL_TIME_ENABLED)
                && sensor.get_option(RS2_OPTION_GLOBAL_TIME_ENABLED) != 1) {
                sensor.set_option(RS2_OPTION_GLOBAL_TIME_ENABLED, 1);
            }
        }
        const auto frame = pipe.wait_for_frames(3500);
        if (!frame.get_depth_frame() || (format.colorWidth && !frame.get_color_frame())) {
            throw std::runtime_error("The requested streams delivered no complete frame");
        }
    } catch (...) {
        pipe.stop();
        throw;
    }
    return profile;
}

Point colorRay(const rs2_intrinsics &intr, const std::array<float, 2> &pixel) {
    Point ray{0, 0, 1};
    if (intr.model != RS2_DISTORTION_MODIFIED_BROWN_CONRADY) {
        rs2_deproject_pixel_to_point(ray.data(), &intr, pixel.data(), 1);
        return ray;
    }
    for (int i = 0; i < 12; ++i) {
        float projected[2];
        rs2_project_point_to_pixel(projected, &intr, ray.data());
        ray[0] += (pixel[0] - projected[0]) / intr.fx;
        ray[1] += (pixel[1] - projected[1]) / intr.fy;
    }
    return ray;
}

NSString *jpeg(const rs2::video_frame &frame) {
    const size_t stride = frame.get_stride_in_bytes();
    const size_t h = frame.get_height();
    auto data = CFDataCreate(kCFAllocatorDefault,
                             static_cast<const UInt8 *>(frame.get_data()), stride * h);
    auto provider = CGDataProviderCreateWithCFData(data);
    auto space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    auto image = CGImageCreate(frame.get_width(), h, 8, 24, stride, space,
                               kCGImageAlphaNone, provider, nullptr, false, kCGRenderingIntentDefault);
    NSMutableData *encoded = [NSMutableData data];
    auto destination = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)encoded,
                                                        CFSTR("public.jpeg"), 1, nullptr);
    if (image && destination) {
        CGImageDestinationAddImage(destination, image, nullptr);
        CGImageDestinationFinalize(destination);
    }
    if (destination) CFRelease(destination);
    if (image) CGImageRelease(image);
    CGColorSpaceRelease(space);
    CGDataProviderRelease(provider);
    CFRelease(data);
    if (!encoded.length) throw std::runtime_error("Could not encode the wall image");
    return [encoded base64EncodedStringWithOptions:0];
}

void jsonEvent(NSDictionary *event) {
    auto data = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (!data) throw std::runtime_error("Could not encode the camera message");
    std::cout.write(static_cast<const char *>(data.bytes), data.length);
    std::cout << std::endl;
}

void snapshot(rs2::pipeline &pipe) {
    try { start(pipe, {640, 480, 15, 640, 480}); }
    catch (const std::exception &) { start(pipe, {480, 270, 30, 424, 240}); }
    try {
        rs2::frameset frames;
        for (int i = 0; i < 24; ++i) frames = pipe.wait_for_frames(3500);
        auto depth = frames.get_depth_frame();
        auto color = frames.get_color_frame();
        if (!depth || !color) throw std::runtime_error("No synchronized depth and color frames");
        auto dp = depth.get_profile().as<rs2::video_stream_profile>();
        auto cp = color.get_profile().as<rs2::video_stream_profile>();
        auto di = dp.get_intrinsics();
        auto ci = cp.get_intrinsics();
        auto d2c = dp.get_extrinsics_to(cp);
        auto c2d = cp.get_extrinsics_to(dp);
        const float units = depth.get_units();
        NSMutableArray *points = [NSMutableArray array];
        for (int y = 4; y < di.height; y += 8) {
            auto row = reinterpret_cast<const uint16_t *>(
                static_cast<const char *>(depth.get_data()) + y * depth.get_stride_in_bytes());
            for (int x = 4; x < di.width; x += 8) {
                float z = row[x] * units;
                if (z < .5f || z > 9.f) continue;
                float pixel[] = {float(x), float(y)};
                Point from, to;
                rs2_deproject_pixel_to_point(from.data(), &di, pixel, z);
                rs2_transform_point_to_point(to.data(), &d2c, from.data());
                if (to[2] <= 0) continue;
                rs2_project_point_to_pixel(pixel, &ci, to.data());
                if (pixel[0] < 0 || pixel[0] >= ci.width || pixel[1] < 0 || pixel[1] >= ci.height) continue;
                [points addObject:@[@(pixel[0]), @(pixel[1]), @(from[0]), @(from[1]), @(from[2])]];
            }
        }
        NSMutableArray *rays = [NSMutableArray arrayWithCapacity:rayRows * rayCols];
        for (int y = 0; y < rayRows; ++y) {
            for (int x = 0; x < rayCols; ++x) {
                auto ray = colorRay(ci, {float(x * (ci.width - 1)) / (rayCols - 1),
                                         float(y * (ci.height - 1)) / (rayRows - 1)});
                Point inDepth;
                rs2_transform_point_to_point(inDepth.data(), &c2d, ray.data());
                [rays addObject:@[@(inDepth[0] - c2d.translation[0]),
                                  @(inDepth[1] - c2d.translation[1]),
                                  @(inDepth[2] - c2d.translation[2])]];
            }
        }
        jsonEvent(@{@"type": @"wall", @"jpeg": jpeg(color), @"width": @(ci.width), @"height": @(ci.height),
                    @"points": points, @"rays": rays, @"cols": @(rayCols), @"rows": @(rayRows),
                    @"origin": @[@(c2d.translation[0]), @(c2d.translation[1]), @(c2d.translation[2])]});
    } catch (...) {
        pipe.stop();
        throw;
    }
    pipe.stop();
}

struct ViewingVolume {
    Point center{}, right{}, up{}, outward{};
    float halfWidth = 0, top = 0, bottom = 0, cameraDistance = 0;

    static float dot(const Point &a, const Point &b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    }

    bool contains(float pixelX, float pixelY, float meters, const rs2_intrinsics &intr) const {
        if (halfWidth == 0) return true;
        const float pixel[] = {pixelX, pixelY};
        Point point;
        rs2_deproject_pixel_to_point(point.data(), &intr, pixel, meters);
        for (size_t axis = 0; axis < point.size(); ++axis) point[axis] -= center[axis];
        const float x = dot(point, right), y = dot(point, up), z = dot(point, outward);
        return std::abs(x) <= halfWidth && y <= top && y >= bottom
            && z >= .24f && z <= cameraDistance - .28f;
    }
};

ViewingVolume loadViewingVolume(NSString *path) {
    if (!path) return {};
    NSData *bytes = [NSData dataWithContentsOfFile:path];
    if (!bytes) return {};
    id object = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
    if (![object isKindOfClass:NSDictionary.class]) return {};
    NSDictionary *data = object;
    auto point = [&](NSString *key, Point &out) {
        id value = data[key];
        if (![value isKindOfClass:NSArray.class] || [value count] != 3) return false;
        for (size_t axis = 0; axis < out.size(); ++axis) {
            if (![value[axis] isKindOfClass:NSNumber.class]) return false;
            out[axis] = [value[axis] floatValue];
            if (!std::isfinite(out[axis])) return false;
        }
        return true;
    };
    ViewingVolume v;
    if (!point(@"center", v.center) || !point(@"right", v.right) ||
        !point(@"up", v.up) || !point(@"outward", v.outward)) return {};
    if (![data[@"widthM"] isKindOfClass:NSNumber.class] || ![data[@"heightM"] isKindOfClass:NSNumber.class]) return {};
    const float width = [data[@"widthM"] floatValue], height = [data[@"heightM"] floatValue];
    v.cameraDistance = -ViewingVolume::dot(v.center, v.outward);
    if (!(width > 0 && height > 0 && v.cameraDistance > .53f)) return {};
    v.halfWidth = width * .5f + .35f;
    v.top = height * .5f + .55f;
    v.bottom = -height * .5f - 1.2f;
    return v;
}

int capture(int probeFrames, NSString *calibrationPath) {
    rs2::pipeline pipe;
    rs2::pipeline_profile profile;
    const Format candidates[] = {{640, 480, 60}, {480, 270, 60}, {640, 480, 30}};
    const Format *selected = nullptr;
    for (const auto &format : candidates) {
        try {
            profile = start(pipe, format);
            selected = &format;
            break;
        } catch (const std::exception &e) {
            std::cerr << format.width << 'x' << format.height << '@' << format.fps
                      << " depth: " << e.what() << '\n';
        }
    }
    if (!selected) throw std::runtime_error("No supported depth profile started. Check USB authorization and connection.");
    auto device = profile.get_device();
    auto stream = profile.get_stream(RS2_STREAM_DEPTH).as<rs2::video_stream_profile>();
    auto intr = stream.get_intrinsics();
    const size_t size = static_cast<size_t>(intr.width) * intr.height;
    const int fps = stream.fps();
    jsonEvent(@{@"type": @"camera", @"name": @(device.get_info(RS2_CAMERA_INFO_NAME)),
                @"usb": @(device.get_info(RS2_CAMERA_INFO_USB_TYPE_DESCRIPTOR)),
                @"firmware": @(device.get_info(RS2_CAMERA_INFO_FIRMWARE_VERSION)),
                @"width": @(intr.width), @"height": @(intr.height), @"hz": @(fps)});

    std::unique_ptr<DepthTracker, decltype(&tracker_destroy)> tracker(
        tracker_create(intr.width, intr.height), tracker_destroy);
    std::vector<uint16_t> mm(size), background(size);
    // Use the fifth farthest valid sample as the room reference. A burst of bad
    // long-range readings no longer marks a stationary surface as foreground.
    using ReferenceSamples = std::array<uint16_t, 5>;
    std::vector<ReferenceSamples> reference(size);
    auto volume = loadViewingVolume(calibrationPath);
    int backgroundFrames = 24;
    const auto resetReference = [&] {
        backgroundFrames = 24;
        std::fill(reference.begin(), reference.end(), ReferenceSamples{});
    };
    double first = 0;
    long lastFrame = 0;
    int count = 0;
    std::cout.precision(15);
    while (running && (!probeFrames || count < probeFrames)) {
        @autoreleasepool {
            pollfd input{STDIN_FILENO, POLLIN, 0};
            if (!probeFrames && poll(&input, 1, 0) > 0) {
                char command;
                if (read(STDIN_FILENO, &command, 1) != 1 || command == 'q') break;
                if (command == 'c') {
                    pipe.stop();
                    try { snapshot(pipe); }
                    catch (const std::exception &e) {
                        jsonEvent(@{@"type": @"capture-error", @"message": @(e.what())});
                    }
                    profile = start(pipe, *selected);
                    intr = profile.get_stream(RS2_STREAM_DEPTH).as<rs2::video_stream_profile>().get_intrinsics();
                    resetReference();
                }
                if (command == 'b') {
                    volume = loadViewingVolume(calibrationPath);
                    resetReference();
                }
            }
            auto depth = pipe.wait_for_frames(3500).get_depth_frame();
            if (!depth) continue;
            const double receipt = epochMs();
            const auto processing = Clock::now();
            const double stamp = depth.get_timestamp();
            const bool comparable = depth.get_frame_timestamp_domain() != RS2_TIMESTAMP_DOMAIN_HARDWARE_CLOCK
                && stamp > receipt - 2000 && stamp <= receipt + 3;
            const float mmPerUnit = depth.get_units() * 1000.f;
            const bool nativeMm = std::abs(mmPerUnit - 1.f) < .00001f;
            unsigned valid = 0;
            for (int y = 0; y < intr.height; ++y) {
                auto row = reinterpret_cast<const uint16_t *>(
                    static_cast<const char *>(depth.get_data()) + y * depth.get_stride_in_bytes());
                for (int x = 0; x < intr.width; ++x) {
                    const auto i = static_cast<size_t>(y) * intr.width + x;
                    mm[i] = nativeMm ? row[x] : static_cast<uint16_t>(std::min(row[x] * mmPerUnit + .5f, 65535.f));
                    valid += mm[i] > 0;
                    if (backgroundFrames) {
                        auto &samples = reference[i];
                        uint16_t value = mm[i];
                        for (auto &sample : samples) {
                            if (value > sample) std::swap(value, sample);
                            else if (!value) break;
                        }
                        if (backgroundFrames == 1) background[i] = samples.back();
                    } else if (mm[i] >= 350 && mm[i] + foregroundGapMm < background[i]
                               && !volume.contains(x, y, mm[i] * .001f, intr)) {
                        mm[i] = 0;
                    }
                }
            }
            Head head{};
            const bool found = !probeFrames && !backgroundFrames
                && tracker_head(tracker.get(), mm.data(), background.data(), &head);
            if (backgroundFrames) --backgroundFrames;
            if (!count || depth.get_frame_number() <= lastFrame) first = receipt;
            ++count;
            lastFrame = depth.get_frame_number();
            if (probeFrames && count != 1 && count % 30 && count != probeFrames) continue;
            std::cout << "{\"type\":\"pose\",\"frame\":" << lastFrame
                      << ",\"receivedMs\":" << receipt << ",\"captureMs\":";
            if (comparable) std::cout << stamp;
            else std::cout << "null";
            std::cout << ",\"valid\":" << double(valid) / size
                      << ",\"center\":" << mm[size / 2 + intr.width / 2] / 1000.0
                      << ",\"background\":" << backgroundFrames << ",\"head\":";
            if (found) {
                Point point;
                const float pixel[] = {head.x, head.y};
                rs2_deproject_pixel_to_point(point.data(), &intr, pixel, head.depth_mm * .001f);
                std::cout << '[' << point[0] << ',' << point[1] << ',' << point[2] << ']';
            } else std::cout << "null";
            std::cout << ",\"processMs\":" << since(processing)
                      << ",\"probeHz\":" << (receipt > first ? (count - 1) * 1000.0 / (receipt - first) : 0)
                      << "}" << std::endl;
        }
    }
    pipe.stop();
    return 0;
}
} // namespace

int main(int argc, char **argv) {
    @autoreleasepool {
        signal(SIGTERM, stop);
        signal(SIGINT, stop);
        signal(SIGPIPE, SIG_IGN);
        const int frames = argc == 3 && std::string(argv[1]) == "--probe" ? std::atoi(argv[2]) : 0;
        const bool snapshotOnly = argc == 2 && std::string(argv[1]) == "--snapshot";
        NSString *calibrationPath = argc == 3 && std::string(argv[1]) == "--calibration"
            ? @(argv[2]) : nil;
        for (int retry = 0; running; ++retry) {
            @autoreleasepool {
                const auto launchedAt = Clock::now();
                try {
                    if (snapshotOnly) {
                        rs2::pipeline pipe;
                        snapshot(pipe);
                        return 0;
                    }
                    return capture(frames, calibrationPath);
                } catch (const std::exception &e) {
                    std::cerr << "D435: " << e.what() << '\n';
                    if (since(launchedAt) > 30000) retry = 0;
                    if (frames || snapshotOnly || retry >= 3 || !running) return 1;
                    jsonEvent(@{@"type": @"camera-error",
                                @"message": @"D435 reconnecting. Clear the view while it relearns the background."});
                    pollfd input{STDIN_FILENO, POLLIN, 0};
                    if (poll(&input, 1, 750 * (retry + 1)) > 0) {
                        char command;
                        if (read(STDIN_FILENO, &command, 1) != 1 || command == 'q') return 0;
                    }
                }
            }
        }
        return 0;
    }
}
