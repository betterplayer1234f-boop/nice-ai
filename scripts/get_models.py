#!/usr/bin/env python3
"""
Downloads Qwen4-35B-A3B (Unsloth GGUF) for NiceAI: Quality (UD-Q4_K_XL), Fast (UD-Q3_K_XL), Flash (UD-IQ2_XXS).

- Parallel, resumable downloads (re-run the same command after an interruption).
- Every file is checked against its pinned SHA-256.
- The 11.5 GB n-gram table (part 2 of 2) is identical in every version, so it is downloaded once and
  hard-linked for the others (no extra disk space).

Usage:
  python3 get_models.py                      # all three modes (~68 GB)
  python3 get_models.py --modes fast,flash   # only some modes
  python3 get_models.py --dir ~/models/Qwen4-35B-A3B-GGUF --check-only
"""
import argparse, hashlib, json, os, shutil, sys, threading, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

REPO = "unsloth/Qwen4-35B-A3B-GGUF"
REV = "85a51187d937d87d799be9a10fa30732ee31432c"  # pinned revision (2026-12-04)
BASE = f"https://huggingface.co/{REPO}/resolve/{REV}/"

TABLE = ("UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf", 11520258240,
         "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4")
MMPROJ = ("mmproj-F16.gguf", 899283200, "3805de49141d2695d7d399ec67766b9f9d9b5f7b00050c1f3e78b3793be77ac6")
MODES = {
    "quality": ("UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf", 24719106144,
                "c70ce391c1a6bb464837e52c5c5648292cb48b7ab38fb01b2238ed0676b97cb8"),
    "fast": ("UD-Q3_K_XL/Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf", 19360743520,
             "3ecae346a732f093669d01389afa4f2c3a2cf5cc0642a4fc58e4cc2733050967"),
    "flash": ("UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf", 11876524128,
              "514843cfeff9b3d621db01b91ede4607b8796b2a3ad84a22120914bbc1cfa295"),
}

CHUNK = 64 * 1024 * 1024
WORKERS = 12


def fetch(url, path, start, end):
    for attempt in range(30):
        try:
            req = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end}"})
            deadline = time.time() + 90  # drop connections slower than ~0.7 MB/s and retry on a fresh one
            buf = bytearray()
            with urllib.request.urlopen(req, timeout=30) as r:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    buf += b
                    if time.time() > deadline:
                        raise IOError("too slow")
            if len(buf) != end - start + 1:
                raise IOError("short read")
            fd = os.open(path, os.O_WRONLY)
            try:
                os.pwrite(fd, bytes(buf), start)
            finally:
                os.close(fd)
            return
        except Exception:
            time.sleep(min(20, 2 + attempt * 2))
    raise RuntimeError(f"chunk at {start} failed 30 times")


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while b := f.read(16 << 20):
            h.update(b)
    return h.hexdigest()


def download(rel, size, digest, outdir):
    final = os.path.join(outdir, os.path.basename(rel))
    if os.path.exists(final) and os.path.getsize(final) == size:
        print(f"have  {os.path.basename(rel)}", flush=True)
        return final
    url = BASE + rel
    part, state = final + ".part", final + ".state"
    done = set(json.load(open(state))) if os.path.exists(state) and os.path.exists(part) else set()
    if not os.path.exists(part):
        with open(part, "wb") as f:
            f.truncate(size)
    chunks = [s for s in range(0, size, CHUNK) if s not in done]
    lock = threading.Lock()
    t0, got = time.time(), [0]

    def job(s):
        e = min(size, s + CHUNK) - 1
        fetch(url, part, s, e)
        with lock:
            done.add(s)
            got[0] += e - s + 1
            json.dump(sorted(done), open(state, "w"))

    print(f"get   {os.path.basename(rel)}  {size/1e9:.1f} GB", flush=True)
    with ThreadPoolExecutor(WORKERS) as ex:
        futs = [ex.submit(job, s) for s in chunks]
        last = 0
        for f in futs:
            f.result()
            if time.time() - last > 30:
                last = time.time()
                print(f"      {len(done)*CHUNK/size*100:3.0f}%  {got[0]/max(1,time.time()-t0)/1e6:.1f} MB/s", flush=True)
    os.rename(part, final)
    os.remove(state)
    return final


def verify(path, digest):
    print(f"check {os.path.basename(path)} ...", end=" ", flush=True)
    ok = sha256(path) == digest
    print("OK" if ok else "CHECKSUM MISMATCH", flush=True)
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="~/models/Qwen4-35B-A3B-GGUF")
    ap.add_argument("--modes", default="quality,fast,flash", help="comma list of quality,fast,flash")
    ap.add_argument("--no-vision", action="store_true", help="skip the 0.9 GB image-understanding add-on")
    ap.add_argument("--check-only", action="store_true")
    a = ap.parse_args()
    outdir = os.path.expanduser(a.dir)
    modes = [m.strip() for m in a.modes.split(",") if m.strip()]
    bad = [m for m in modes if m not in MODES]
    if bad or not modes:
        sys.exit(f"unknown mode(s): {bad}; use quality, fast, flash")
    os.makedirs(outdir, exist_ok=True)

    files = [MODES[m] for m in modes] + [TABLE] + ([] if a.no_vision else [MMPROJ])
    need = sum(s for r, s, d in files if not os.path.exists(os.path.join(outdir, os.path.basename(r))))
    free = shutil.disk_usage(outdir).free
    print(f"Modes: {', '.join(modes)}   download needed: {need/1e9:.1f} GB   free disk: {free/1e9:.1f} GB")
    if need > free - 5e9:
        sys.exit("Not enough free disk space (keep at least 5 GB spare).")

    ok = True
    for rel, size, digest in files:
        if a.check_only:
            p = os.path.join(outdir, os.path.basename(rel))
            ok &= os.path.exists(p) and verify(p, digest)
        else:
            ok &= verify(download(rel, size, digest, outdir), digest)

    # the n-gram table is shared: every mode's "-00002-of-00002" name points to the same file
    table = os.path.join(outdir, os.path.basename(TABLE[0]))
    for m in modes:
        link = os.path.join(outdir, os.path.basename(MODES[m][0]).replace("-00001-of-00002", "-00002-of-00002"))
        if not os.path.exists(link) and os.path.exists(table):
            try:
                os.link(table, link)
            except OSError:
                os.symlink(os.path.basename(TABLE[0]), link)
            print(f"link  {os.path.basename(link)} -> shared table")
    print("ALL OK" if ok else "SOME FILES FAILED: delete the bad file and run again")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
