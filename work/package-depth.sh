#!/bin/bash
set -euo pipefail
sdk="$PWD/work/rs-sdk"
dir="$PWD/outputs/portal/bin"
usb="$PWD/work/usb-sdk/lib/libusb-1.0.dylib"
real="$(find "$sdk/lib" -type f -name 'librealsense2.*.dylib' -print -quit)"
cp "$usb" "$dir/libusb-1.0.dylib"
cp "$real" "$dir/librealsense2.2.59.dylib"
install_name_tool -id '@rpath/libusb-1.0.dylib' "$dir/libusb-1.0.dylib"
install_name_tool -id '@rpath/librealsense2.2.59.dylib' -change "$usb" '@loader_path/libusb-1.0.dylib' "$dir/librealsense2.2.59.dylib"
codesign --force --sign - "$dir/libusb-1.0.dylib"
codesign --force --sign - "$dir/librealsense2.2.59.dylib"
clang++ -O2 -std=c++17 work/depth.o work/libportal_tracker.a "$dir/librealsense2.2.59.dylib" -Wl,-rpath,@loader_path \
   -framework Foundation -framework CoreGraphics -framework ImageIO -framework Security -o "$dir/portal-depth"
otool -L "$dir/portal-depth" "$dir/librealsense2.2.59.dylib"
