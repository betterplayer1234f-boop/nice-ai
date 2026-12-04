#!/bin/bash
U=$HOME/niceai/tools/uitest
cd ~/niceai && npx vite build --minify false --outDir $U/dist --emptyOutDir >/dev/null 2>&1 || { echo BUILD FAILED; exit 1; }
rm -rf $U/assets && cp -r $U/dist/assets $U/ && python3 -c "
h=open('$U/dist/index.html').read().replace('<script type=\"module\"','<script src=\"/err.js\"></script><script src=\"/mock.js\"></script><script type=\"module\"',1)
open('$U/index.html','w').write(h)"
echo deployed
