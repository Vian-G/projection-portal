#!/bin/bash
set -euo pipefail
clang -O2 -fobjc-arc -framework AppKit -framework CoreGraphics -framework WebKit outputs/portal/native/host.m -o outputs/portal/bin/portal-host
work/rust/bin/rustc --edition 2021 --crate-name portal_tracker --crate-type staticlib -C opt-level=3 --extern skeleton_depth=work/libskeleton_depth.rlib outputs/portal/native/tracker.rs -o work/libportal_tracker.a
clang++ -std=c++17 -O2 -fobjc-arc -I work/librealsense/include -c outputs/portal/native/depth.mm -o work/depth.o
bash work/package-depth.sh
work/node-v24.14.0-darwin-x64/bin/node work/build-portal.mjs
