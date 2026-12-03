# Projection Portal

A head-tracked virtual window using a projector,
Intel RealSense D435 and an Intel Mac.

## Features

- Metric off-axis perspective projection
- Automatic projector calibration and keystone correction
- Multi-capture calibration consistency checking
- Depth-only head tracking with adaptive smoothing
- Procedural Minecraft-style voxel environment
- Experimental photorealistic Gaussian splatting
- Live performance and tracking diagnostics

## Hardware

Tested on a 2017 Intel iMac with Radeon Pro 555,
a RealSense D435 and an HDMI projector.

The projector and camera face the wall from behind
the viewer. The viewer faces the projected portal.

## Launch

For an existing provisioned local installation:

    outputs/portal/launch.command --auto-fit

Clear the camera's view during calibration and
background learning.

## Controls

| Key | Action |
| --- | --- |
| A | Automatic calibration |
| C | Manual calibration |
| V | Minecraft / calibration tunnel |
| G | Photorealistic garden |
| B | Relearn empty background |
| S | Simulated tracking |
| M | Performance measurement |
| D | Blank projection |
| H | Toggle HUD |
| Q | Quit |

## Benchmarks

Measured December 2, 2026 at 1280 x 720.

| Scene | FPS | Filtered 3D RMS | Median software latency |
| --- | ---: | ---: | ---: |
| Minecraft | 58.7 | 3.75 mm | 23.5 ms |
| Calibration tunnel | 60.0 | 6.28 mm | 24.2 ms |
| Gaussian splat garden | 12.8 | 11.69 mm | 26.6 ms |

All three tests reported 100% head lock on delivered
pose samples. Gaussian splatting substantially reduces
the rendering and pose-consumption rates.

Software latency is not optical motion-to-photon latency.
RMS measurements describe variation, not absolute accuracy.

## Dependencies and attribution

- VintagePhebe/head-tracked-3d-display
- Three.js 0.186.1
- SkeletonDepth 0.3.0
- librealsense 2.59.2
- libusb 1.0.30
- Spark 2.4.0
- Mip-NeRF 360 garden scan

Existing third-party notices are in outputs/portal/licenses.

## Development status

Working prototype, v0.2.0.

This repository is a source snapshot. The local installation
uses an existing dependency toolchain and native binaries.
A standalone fresh-machine installation is not yet supported.

Generated bundles, camera calibration, native binaries,
downloaded dependencies and scan assets are excluded.

Third-party redistribution permissions must be reviewed
before public distribution.
