# Projection Portal

Open Terminal and run this command. You can also double-click **launch.command** in Finder.

```sh
/Users/vian/Documents/Codex/2026-12-02/build-a-working-head-tracked-projection/outputs/portal/launch.command
```

Enter your Mac password when Terminal prompts. macOS requires administrator privileges to claim the D435 USB interface. The display window runs in your normal session. The launcher selects the connected extended display and restores its previous mode when you quit.

## Set up the wall

1. Focus the projector window and press **C**. The projector shows a white rectangle and the iMac opens the calibration controls.
2. Aim the D435 so the picture includes the whole white outline and the back of the viewer’s head and shoulders at the intended standing position. Keep the camera and projector fixed after calibration.
3. Clear the viewing area. Click **Capture wall** on the iMac, then click the four outside corners of the white outline as prompted. A skewed outline is fine if all four corners are visible on the same flat wall.
4. Accept the suggested portal dimensions or enter a smaller rectangle. Save the calibration. The software fits the rectangle inside the projected footprint and counter-warps the image so the virtual window stays rectangular on the wall. Older saved calibrations gain skew correction after a fresh four-corner capture.
5. Allow the D435 to learn the empty area before stepping into view. Face the wall and move left, right, up, and closer. The front of the tunnel should stay attached to the projected rectangle as the interior shifts.

The D435 takes a color still during calibration so you can identify the projected corners. Live tracking uses infrared depth with the D435 emitter enabled. The depth helper uses the saved wall transform to limit foreground detection to the viewing area. It learns the room from several depth samples per pixel. The eye pose passes through a three-sample median and an adaptive low-pass filter. The filter smooths more strongly while you stand still and follows deliberate movement more quickly. The eye estimate uses a fixed offset from the tracked crown and rear-head depth. The initial values are 10 cm down and 17 cm toward the wall. Keep facing the portal during use. Recalibrate after moving the equipment or changing the projected image geometry.

## Controls

- **C** opens wall calibration on the iMac.
- **B** learns the empty background again. Stand out of the camera’s view while it samples.
- **S** switches between simulated and tracked eye position. Move the mouse for X/Y and scroll for Z in simulation.
- **M** starts a ten-second measurement after a short countdown and writes render and tracking statistics to Terminal. Hold still for the jitter measurement.
- **D** blanks the projector raster for a dark-room tracking test. Press **D** again to restore the image.
- **H** shows or hides the overlay. **Q** or **Escape** quits.

Add `--simulate` to the same launch command for camera-free simulation, or `--simulate --benchmark` for a ten-second rendering benchmark. Both run without administrator authorization.

## Measurements on this iMac

- The D435 negotiated **480 Mbit/s USB**. At **480×270 Z16**, it delivered **59.91 depth FPS** over 180 frames. **640×480 at 60 Hz** failed to start on this link. An initial probe delivered **30.04 FPS** at 640×480.
- A synchronized **640×480** RGB and metric-depth wall snapshot succeeded. The projector was connected as an extended display. macOS offered **1920×1080 at 60 Hz**, which the app used for HDMI output.
- The fullscreen simulated run rendered a **1280×720** buffer at **59.7 FPS**, with **18 ms p95** frame interval. The three wall-plane corners mapped to the fixed viewport corners with a moving simulated eye.
- The current corrected wall rectangle is **94.1 × 72.5 cm**. The original outline deviated by up to **53.6 mm** from its uncorrected rectangle fit. The fitted wall plane had a **19.7 mm RMS** depth residual. Recalibrate after changing the position of either device.
- The recalibrated live tests drew **59.3 to 60.0 FPS**. In the lights-off, black-output sample, depth continued at **58.8 delivered samples per second** and the tracker produced an accepted eye estimate on **84%** of those samples. The estimates were unstable in that window. The accepted samples reached browser render submission in **27.3 ms median** and **33.9 ms p95** from the sensor timestamp.
- In the centered stationary comparison before the viewing-area filter, the tracker accepted **37.2%** of samples with projection on and **35.8%** with projection blanked. The rendered horizontal pose varied by **1.28 m RMS** and **1.51 m RMS**, respectively. Sensor-to-render-submission latency stayed near **25 ms median** and **33 ms p95** in both samples.
- The first live sample with the new skew correction and calibrated viewing-area filter drew **60.0 FPS** at **1280×720**. It accepted **99.7%** of delivered samples. Sensor-to-render-submission delay was **27.1 ms median** and **34.2 ms p95**.
- With smoothing enabled, the live render ran at **59.3 FPS** with **58.8 depth updates per second** delivered to the renderer. The stationary software test used synthetic poses. It reduced RMS position jitter from **3.62 mm to 0.93 mm**, suppressed a single-frame spike, and added **16.7 ms** at the midpoint of the tested lateral movement. A controlled live stationary sample is still needed to measure physical jitter.
- During the depth-only probe, the median sensor timestamp to SDK delivery was **14.65 ms** across the sampled frames. The measurement control also reports software latency to browser render submission. Optical motion-to-photon latency requires an optical timing measurement.

## Sources

The portal adapts the [VintagePhebe renderer](https://github.com/VintagePhebe/head-tracked-3d-display/tree/05a5f3752fbdb74c1bcb710f3a8716b5f46f6617), including its off-axis projection math, Three.js renderer, depth calibration scene, mouse simulator, One Euro pose filter and frame monitor. It uses [Three.js 0.186.1](https://www.npmjs.com/package/three/v/0.186.1), [SkeletonDepth 0.3.0](https://docs.rs/crate/skeleton-depth/0.3.0), [librealsense 2.59.2](https://github.com/realsenseai/librealsense/releases/tag/v2.59.2) and [libusb 1.0.30](https://github.com/libusb/libusb/releases/tag/v1.0.30). The small AppKit and WebKit host places the view on HDMI and passes camera measurements locally. Runtime assets and libraries are bundled for this Intel Mac.
