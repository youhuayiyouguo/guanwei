#!/usr/bin/env python3
"""
观微（Guanwei）M1 Ground Truth — 公开 CC BY 4.0 样本轻量抓取辅助脚本（可选，仅供复现原始样本）。

说明（诚实边界）：
- 数据集 `nebius/SWE-rebench-openhands-trajectories`（CC BY 4.0）为单个约 2.08 GB Parquet、17 个 Row Group；
  HuggingFace Datasets Server 的 rows/first-rows 接口因 row group 超过 300 MB 扫描上限返回 422/501，
  因此本脚本采用 HTTP Range 随机读取**最后一个 Row Group（row_group=16，1538 行，约 45 MB 压缩列）**，
  只抽取确定性的少量样本（≤25 行），绝不下载全量数据集。
- 依赖：`pyarrow`（仅在临时 Python venv 中安装，本仓库无运行时依赖）；未安装时请先
  `python3 -m venv /tmp/gw-gt-venv && /tmp/gw-gt-venv/bin/pip install pyarrow` 后用该解释器运行。
- 输出的原始 JSON 仅供 `scripts/import-public-gt.mjs` 脱敏转换使用，**严禁入仓**；
  包含原始轨迹正文/源码/路径/身份字段，使用完毕必须立即删除。

用法：
  /tmp/gw-gt-venv/bin/python scripts/fetch-public-gt-sample.py --out /tmp/gw-gt-raw-public.json
"""
import argparse
import io
import json
import urllib.request

DATASET = "nebius/SWE-rebench-openhands-trajectories"
DATASET_API = "https://huggingface.co/api/datasets/nebius/SWE-rebench-openhands-trajectories"
PARQUET_URL = "https://huggingface.co/datasets/nebius/SWE-rebench-openhands-trajectories/resolve/main/trajectories.parquet"
FILE_SIZE = 2079503354
ROW_GROUP = 16
LICENSE = "CC BY 4.0"
LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/"
USER_AGENT = "guanwei-gt-research/1.0"


class HttpRangeFile(io.RawIOBase):
    """Read-only seekable file over HTTP Range（避免下载全量 2 GB Parquet）。"""

    def __init__(self, url, size):
        self.url = url
        self.size = size
        self.pos = 0
        self.requests = 0
        self.bytes = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        if whence == 0:
            self.pos = offset
        elif whence == 1:
            self.pos += offset
        elif whence == 2:
            self.pos = self.size + offset
        return self.pos

    def readinto(self, buf):
        if self.pos >= self.size:
            return 0
        n = min(len(buf), self.size - self.pos)
        req = urllib.request.Request(
            self.url,
            headers={"Range": f"bytes={self.pos}-{self.pos + n - 1}", "User-Agent": USER_AGENT},
        )
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = resp.read()
        if len(data) != n:
            raise IOError(f"short read {len(data)} != {n}")
        buf[:n] = data
        self.pos += n
        self.requests += 1
        self.bytes += n
        return n


def fetch_revision():
    req = urllib.request.Request(DATASET_API, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8")).get("sha")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, help="输出原始 JSON 的本地临时路径（严禁入仓）")
    args = parser.parse_args()

    import pyarrow.parquet as pq  # 延迟导入，仅在具备 pyarrow 的环境运行

    revision = fetch_revision()
    remote = HttpRangeFile(PARQUET_URL, FILE_SIZE)
    pf = pq.ParquetFile(remote)
    small = pf.read_row_group(ROW_GROUP, columns=["trajectory_id", "instance_id", "repo", "exit_status", "resolved"]).to_pydict()
    n = len(small["exit_status"])
    selected = []

    def take(pred, limit):
        count = 0
        for i in range(n):
            if i in selected:
                continue
            if pred(i):
                selected.append(i)
                count += 1
                if count >= limit:
                    return

    take(lambda i: "AgentStuckInLoopError" in str(small["exit_status"][i]), 99)
    take(lambda i: "maximum iteration" in str(small["exit_status"][i]), 8)
    take(lambda i: str(small["exit_status"][i]) == "submit" and int(small["resolved"][i]) == 1, 8)
    take(lambda i: str(small["exit_status"][i]) == "submit" and int(small["resolved"][i]) == 0, 2)
    take(lambda i: "Timeout" in str(small["exit_status"][i]), 99)
    selected = sorted(selected)

    full = pf.read_row_group(ROW_GROUP, columns=["trajectory_id", "instance_id", "repo", "trajectory", "exit_status", "resolved"]).to_pydict()
    rows = []
    for i in selected:
        rows.append(
            {
                "row_index_in_row_group": i,
                "trajectory_id": full["trajectory_id"][i],
                "instance_id": full["instance_id"][i],
                "repo": full["repo"][i],
                "trajectory": full["trajectory"][i],
                "exit_status": full["exit_status"][i],
                "resolved": full["resolved"][i],
            }
        )
    payload = {
        "dataset": DATASET,
        "dataset_url": f"https://huggingface.co/datasets/{DATASET}",
        "license": LICENSE,
        "license_url": LICENSE_URL,
        "revision": revision,
        "row_group": ROW_GROUP,
        "row_group_rows": n,
        "rows": rows,
    }
    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
    print(
        json.dumps(
            {
                "ok": True,
                "rows": len(rows),
                "revision": revision,
                "range_requests": remote.requests,
                "range_bytes": remote.bytes,
                "warning": "原始样本仅限本地临时使用，请运行 import-public-gt.mjs 脱敏后立即删除",
            }
        )
    )


if __name__ == "__main__":
    main()
