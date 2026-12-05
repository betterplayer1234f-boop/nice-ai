#!/usr/bin/env python3
"""Download SC117's abliterated (uncensored) Qwen4-35B-A3B UD quants, reusing get_models.py's downloader.

Only the shard-1 files are downloaded: shard 2 (the 11.5 GB n-gram table), the MTP head and the vision
add-on are byte-identical to the stock files, so they are hard-linked from the stock folder.
"""
import os, sys

sys.path.insert(0, os.path.expanduser("~/niceai/scripts"))
import get_models as gm  # noqa: E402

REPO = "SC117/Qwen4-35B-A3B-abliterated-UD-GGUF"
REV = "e37cb4dda0a125f1c3e62d882235c7513ee670f6"  # pinned 2026-12-05
gm.BASE = f"https://huggingface.co/{REPO}/resolve/{REV}/"

STOCK = os.path.expanduser("~/models/Qwen4-35B-A3B-GGUF")
OUT = os.path.expanduser("~/models/Qwen4-35B-A3B-abliterated-GGUF")
FILES = {
    "flash": ("UD-IQ2_XS/Qwen4-35B-A3B-abliterated-UD-IQ2_XS-00001-of-00002.gguf", 12954108000,
              "6a87c51d3d7480882821c2afeceff9df9791484526e0caacbc729d20dc4087bb"),
    "fast": ("UD-Q3_K_XL/Qwen4-35B-A3B-abliterated-UD-Q3_K_XL-00001-of-00002.gguf", 19360743520,
             "bf31f8e2b48fc6776471413c2d23ce49f23de60d65439616440051ebdafd6d4e"),
    "quality": ("UD-Q4_K_XL/Qwen4-35B-A3B-abliterated-UD-Q4_K_XL-00001-of-00002.gguf", 24719106144,
                "aeb7f031efa5863aca942640c14a20c7d4f3402970ab72c33ddb4b94426cf511"),
}

os.makedirs(OUT, exist_ok=True)
table = os.path.join(STOCK, "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf")
assert os.path.getsize(table) == gm.TABLE[1], "stock n-gram table missing"
for extra in ("mmproj-F16.gguf", "mtp-Qwen4-35B-A3B-Q8_0.gguf"):
    if not os.path.exists(os.path.join(OUT, extra)):
        os.link(os.path.join(STOCK, extra), os.path.join(OUT, extra))

ok = True
for mode in (sys.argv[1].split(",") if len(sys.argv) > 1 else FILES):
    rel, size, digest = FILES[mode]
    path = gm.download(rel, size, digest, OUT)
    ok &= gm.verify(path, digest)
    shard2 = os.path.join(OUT, os.path.basename(rel).replace("00001-of", "00002-of"))
    if not os.path.exists(shard2):
        os.link(table, shard2)
print("ALL OK" if ok else "SOME FILES FAILED")
sys.exit(0 if ok else 1)
