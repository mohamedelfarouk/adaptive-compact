"""Reduce the Codex driver's --json output to what happened, in order.

Usage: python bench/lib/codexlog.py <file from cli.js --json> > trial.json

Kept: the order of the server's messages by kind, the tool calls and their answers, the messages sent
as the user, the agent's own messages, and how long the compaction item took. Left out: everything
about the account and the machine (the usage-limit lines of the tool's answer are masked).
"""
import json
import re
import sys


def main(path: str) -> None:
    steps = []
    model = None
    for line in open(path, encoding="utf-8"):
        line = line.strip()
        if not line.startswith("{"):
            continue
        row = json.loads(line)
        method = row.get("method")
        params = row.get("params") if isinstance(row.get("params"), dict) else {}
        result = row.get("result")
        if isinstance(result, dict) and "thread" in result and model is None:
            model = result.get("model")
            steps.append({"what": "thread started", "model": model, "sandbox": (result.get("sandbox") or {}).get("type"), "approval": result.get("approvalPolicy")})
            continue
        if method is None:
            if result == {}:
                steps.append({"what": "answer {} to a request of the driver"})
            continue
        item = params.get("item") if isinstance(params.get("item"), dict) else None
        turn = params.get("turn") if isinstance(params.get("turn"), dict) else None
        if method in ("turn/started", "turn/completed") and turn is not None:
            steps.append({"what": method, "turn": str(turn.get("id"))[-6:], "status": turn.get("status")})
        elif method == "item/tool/call":
            steps.append({"what": method, "tool": params.get("tool"), "arguments": params.get("arguments")})
        elif method == "thread/tokenUsage/updated":
            usage = params.get("tokenUsage") or {}
            steps.append({"what": method, "tokens": (usage.get("last") or {}).get("totalTokens"), "window": usage.get("modelContextWindow")})
        elif method == "item/started" and item is not None and item.get("type") == "contextCompaction":
            steps.append({"what": "item/started", "item": "contextCompaction"})
        elif method == "item/completed" and item is not None:
            kind = item.get("type")
            if kind == "contextCompaction":
                took = None
                if isinstance(item.get("startedAtMs"), int) and isinstance(item.get("completedAtMs"), int):
                    took = item["completedAtMs"] - item["startedAtMs"]
                steps.append({"what": "item/completed", "item": kind, "ms": took})
            elif kind == "agentMessage":
                steps.append({"what": "the agent said", "text": item.get("text")})
            elif kind == "userMessage":
                texts = [part.get("text") for part in item.get("content") or [] if isinstance(part, dict)]
                steps.append({"what": "sent as the user", "text": "\n".join(text for text in texts if text)})
            elif kind == "dynamicToolCall":
                texts = [part.get("text") for part in item.get("contentItems") or [] if isinstance(part, dict)]
                answer = "\n".join(text for text in texts if text)
                answer = re.sub(r"(?m)^(.*window): .*$", r"\1: [left out]", answer)
                steps.append({"what": "the tool answered", "text": answer})
    json.dump({"steps": steps}, sys.stdout, indent=1, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1])
