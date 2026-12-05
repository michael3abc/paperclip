#!/usr/bin/env python3
"""Aggregate journal JSON from stdin without retaining request content.

journalctl --user -u paperclip.service --since START --until END --output=json --no-pager |
  python3 server/scripts/rank-request-durations.py > /absolute/evidence/ranking.json

Totals measure elapsed time, not CPU. Percentiles use nearest rank. UUID and
issue-identifier aliases share a bucket. Long polls are flagged, not discarded.
"""
import collections
import json
import math
from pathlib import Path
import re
import sys

# Match source route templates so parameter values never become report labels.
templates = []
for source in (Path(__file__).resolve().parents[1] / "src" / "routes").rglob("*.ts"):
    for match in re.finditer(r'\.(get|post|put|patch|delete|head|options)\(\s*["\'](/[^"\'\n]*)["\']', source.read_text()):
        method, route = match.groups()
        if not re.fullmatch(r"/[A-Za-z0-9_:/.-]+", route):
            continue
        parts = route.split("/")
        pattern = "/".join("[^/]+" if part.startswith(":") else re.escape(part) for part in parts)
        label = "/api" + "/".join(":id" if part.startswith(":") else part for part in parts)
        templates.append((sum(not part.startswith(":") for part in parts), method.upper(), re.compile("^" + pattern + "/?$"), label))
templates.sort(key=lambda row: row[0], reverse=True)

routes = collections.defaultdict(list)
rows = 0
for line in sys.stdin:
    try:
        outer = json.loads(line)
        record = json.loads(outer["MESSAGE"])
    except (ValueError, KeyError, TypeError):
        continue
    if not isinstance(record, dict) or not isinstance(record.get("req"), dict):
        continue
    request = record["req"]
    elapsed = record.get("responseTime")
    url = request.get("url", "")
    if not isinstance(url, str) or not url.startswith("/api/"):
        continue
    if not isinstance(elapsed, (int, float)) or not math.isfinite(elapsed) or elapsed < 0:
        continue
    method = request.get("method")
    if method not in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}:
        method = "OTHER"
    path = url.split("?", 1)[0][4:]
    label = next((label for _, verb, pattern, label in templates
                  if verb == method and pattern.fullmatch(path)), "/api/:unmatched")
    routes[(method, label)].append(elapsed)
    rows += 1

summary = []
for (method, route), values in routes.items():
    values.sort()
    summary.append({
        "method": method, "route": route, "count": len(values),
        "totalMs": round(sum(values), 1), "meanMs": round(sum(values) / len(values), 1),
        "p95Ms": round(values[math.ceil(len(values) * .95) - 1], 1),
        "longLived": bool(re.search(r"/(?:events|stream)(?:/|$)", route)),
    })
json.dump({"requests": rows, "unmatchedRequests": sum(len(values) for (_, route), values in routes.items() if route == "/api/:unmatched"),
           "byTotal": sorted(summary, key=lambda row: row["totalMs"], reverse=True),
           "byP95": sorted(summary, key=lambda row: row["p95Ms"], reverse=True)}, sys.stdout, indent=2)
