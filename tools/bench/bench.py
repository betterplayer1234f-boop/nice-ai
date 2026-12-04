#!/usr/bin/env python3
"""Benchmark llama-server settings: start server, run fixed prompts, record tok/s."""
import json, os, re, subprocess, sys, time, urllib.request

ENGINE = os.path.expanduser("~/.local/share/niceai/engine/llama/current")
MODELS = os.path.expanduser(os.environ.get("BENCH_MODELS", "~/models/qwen3.8-27b-abliterated"))
MMPROJ = f"{MODELS}/mmproj-model-bf16.gguf"
PORT = 8790
LOGDIR = os.path.dirname(os.path.abspath(__file__)) + "/logs"
os.makedirs(LOGDIR, exist_ok=True)

PROMPTS = [
    ("prose", "Write a detailed paragraph about the history of Vienna.", 0.7),
    ("code", "Write a Python function that parses a CSV file and returns the average of each numeric column. Include type hints.", 0.6),
    # long prompt: measures prompt processing (prefill) speed
    ("long", "Summarize this log in 3 bullet points:\n" + "\n".join(f"[{i:05d}] worker-{i % 7} processed batch {i * 13 % 997} in {i % 89} ms, queue depth {i % 31}" for i in range(400)), 0.3),
]


def vram():
    o = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout
    return int(o.strip().split("\n")[0])


def run(name, model, args, n=200):
    log = open(f"{LOGDIR}/{name}.log", "w")
    cmd = [f"{ENGINE}/llama-server", "-m", f"{MODELS}/{model}", "--port", str(PORT), "--no-webui", "-np", "1", *args]
    p = subprocess.Popen(cmd, cwd=ENGINE, env={**os.environ, "LD_LIBRARY_PATH": ENGINE}, stdout=log, stderr=subprocess.STDOUT)
    t0 = time.time()
    ok = False
    while time.time() - t0 < 300:
        if p.poll() is not None:
            break
        try:
            if urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=2).status == 200:
                ok = True
                break
        except Exception:
            pass
        time.sleep(1)
    load = time.time() - t0
    res = {"name": name, "load_s": round(load, 1)}
    if not ok:
        p.kill()
        log.close()
        tail = open(f"{LOGDIR}/{name}.log").read()[-600:]
        res["error"] = "failed to start: " + tail.replace("\n", " | ")
        print(json.dumps(res), flush=True)
        return res
    res["vram_mb"] = vram()
    for pname, prompt, temp in PROMPTS:
        body = json.dumps({"messages": [{"role": "user", "content": prompt}], "max_tokens": n, "temperature": temp, "seed": 42,
                           "chat_template_kwargs": {"enable_thinking": False}}).encode()
        try:
            r = json.load(urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{PORT}/v1/chat/completions", body, {"Content-Type": "application/json"}), timeout=600))
            tm = r.get("timings", {})
            res[pname] = round(tm.get("predicted_per_second", 0), 2)
            if pname == "long":
                res["prefill"] = round(tm.get("prompt_per_second", 0), 1)
            if "draft_n" in tm:
                res[pname + "_accept"] = f"{tm.get('draft_n_accepted')}/{tm.get('draft_n')}"
        except Exception as e:
            res[pname] = f"ERR {e}"
    p.terminate()
    try:
        p.wait(20)
    except Exception:
        p.kill()
    log.close()
    txt = open(f"{LOGDIR}/{name}.log").read()
    m = re.findall(r"offloaded (\d+)/(\d+) layers", txt)
    if m:
        res["gpu_layers"] = f"{m[-1][0]}/{m[-1][1]}"
    m = re.findall(r"n_ctx\s*=\s*(\d+)", txt)
    if m:
        res["ctx"] = m[-1]
    print(json.dumps(res), flush=True)
    time.sleep(3)
    return res


if __name__ == "__main__":
    plan = json.load(open(sys.argv[1]))
    for job in plan:
        run(job["name"], job["model"], job["args"])
