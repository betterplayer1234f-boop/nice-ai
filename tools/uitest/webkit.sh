#!/bin/bash
# Renders the mock app in the REAL engine (WebKitGTK MiniBrowser) on a hidden X screen and saves a PNG.
# Needs: python3 -m http.server 8977 running in this folder.   usage: webkit.sh <out.png> "?page=chat-demo" [waitSeconds]
U=$(cd "$(dirname "$0")" && pwd); out=$1; q=$2; wait=${3:-8}
T=$(mktemp -d); D=:97
Xvfb $D -screen 0 1400x940x24 -fbdir $T -nolisten tcp >/dev/null 2>&1 & XP=$!
sleep 1
env -u WAYLAND_DISPLAY DISPLAY=$D GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 /usr/lib/webkit2gtk-4.1/MiniBrowser --full-screen --profile-dir=$T/prof "http://localhost:8977/$q" >/dev/null 2>&1 & MP=$!
sleep $wait
python3 $U/xwd2png.py $T/Xvfb_screen0 "$out"
kill $MP 2>/dev/null; sleep 0.3; kill $XP 2>/dev/null; wait 2>/dev/null; rm -rf $T
