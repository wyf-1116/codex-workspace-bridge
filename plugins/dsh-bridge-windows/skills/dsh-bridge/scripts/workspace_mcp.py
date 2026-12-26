#!/usr/bin/env python3
"""Minimal stdio MCP server exposing only dsh_workspace_ensure(root)."""

import json
import os
import re
from pathlib import Path
import sys

TOOL_NAME = "dsh_workspace_ensure"
SERVER_VERSION = "0.1.0"
MAX_MCP_LINE = 64 * 1024
MAX_SOCKET_RESPONSE = 8192
MAX_ROOT_BYTES = 2048

SUPPORTED_PROTOCOLS = {"2024-11-05", "2025-03-26", "2025-06-18"}


def tool_error(code, message):
    payload = {"error": {"code": code, "message": message}}
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": True,
    }


def tool_success(result):
    return {
        "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
        "isError": False,
    }


def call_pipe(root):
    try:
        root_bytes = root.encode("utf-8")
    except UnicodeEncodeError:
        return tool_error("INVALID_ROOT", "root is invalid")
    if len(root_bytes) > MAX_ROOT_BYTES or any(ch in root for ch in ("\x00", "\r", "\n")):
        return tool_error("INVALID_ROOT", "root is invalid")
    try:
        private = Path.home()/".local/state/codex-workspace-bridge/channel.json"
        info = json.loads(private.read_text(encoding="utf-8"))
        channel, token = info["channel"], info["token"]
        if not all(isinstance(s, str) and re.fullmatch("[0-9a-f]{64}", s) for s in (channel,token)):
            raise ValueError()
        request = json.dumps({"root":root,"token":token},ensure_ascii=False).encode("utf-8")+b"\n"
        with open(r"\\.\pipe\dsh-workspace-"+channel,"r+b",buffering=0) as pipe:
            pipe.write(request)
            response_bytes = pipe.readline(MAX_SOCKET_RESPONSE+1)
        if len(response_bytes)>MAX_SOCKET_RESPONSE:
            raise ValueError()
    except (OSError,ValueError,TypeError,KeyError):
        return tool_error("PIPE_UNAVAILABLE","Check the local Harness Desktop plugin and restart Harness.")
    if not response_bytes:
        return tool_error("INVALID_RESPONSE", "workspace pipe returned no response")
    line = bytes(response_bytes).split(b"\n", 1)[0]
    try:
        response = json.loads(line.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return tool_error("INVALID_RESPONSE", "workspace pipe returned invalid JSON")
    if not isinstance(response, dict):
        return tool_error("INVALID_RESPONSE", "workspace pipe response must be an object")

    error = response.get("error")
    if isinstance(error, dict):
        code = error.get("code") if isinstance(error.get("code"), str) else "WORKSPACE_ERROR"
        message = error.get("message") if isinstance(error.get("message"), str) else "workspace request failed"
        return tool_error(code, message)

    result = {
        "id": response.get("id"),
        "root": response.get("root"),
        "created": response.get("created"),
    }
    if not isinstance(result["id"], str) or not result["id"]:
        return tool_error("INVALID_RESPONSE", "workspace pipe response has no id")
    if result["root"] != root or not isinstance(result["created"], bool):
        return tool_error("INVALID_RESPONSE", "workspace pipe response is invalid")
    return tool_success(result)


def write_message(message):
    data = json.dumps(message, ensure_ascii=True, separators=(",", ":")).encode("utf-8") + b"\n"
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def rpc_error(request_id, code, message):
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": code, "message": message},
    }


def handle_request(message):
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
        if isinstance(message, dict) and "id" in message:
            return rpc_error(message.get("id"), -32600, "invalid request")
        return None
    if "id" not in message:
        return None

    request_id = message.get("id")
    method = message.get("method")
    if not isinstance(method, str):
        return rpc_error(request_id, -32600, "invalid request")

    if method == "initialize":
        params = message.get("params")
        requested = params.get("protocolVersion") if isinstance(params, dict) else None
        protocol = requested if requested in SUPPORTED_PROTOCOLS else "2024-11-05"
        result = {
            "protocolVersion": protocol,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "dsh-workspace", "version": SERVER_VERSION},
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {
            "tools": [
                {
                    "name": TOOL_NAME,
                    "description": "Register the current authorized workspace root if it is not already registered.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {"root": {"type": "string"}},
                        "required": ["root"],
                        "additionalProperties": False,
                    },
                }
            ]
        }
    elif method == "tools/call":
        params = message.get("params")
        if not isinstance(params, dict) or params.get("name") != TOOL_NAME:
            return rpc_error(request_id, -32602, "unknown tool")
        arguments = params.get("arguments")
        if (
            not isinstance(arguments, dict)
            or set(arguments.keys()) != {"root"}
            or not isinstance(arguments.get("root"), str)
        ):
            return rpc_error(request_id, -32602, 'arguments must be exactly {"root": string}')
        result = call_pipe(arguments["root"])
    else:
        return rpc_error(request_id, -32601, "method not found")

    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def main():
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer
    while True:
        try:
            line = stdin.readline(MAX_MCP_LINE + 1)
        except KeyboardInterrupt:
            return 0
        if not line:
            return 0
        if len(line) > MAX_MCP_LINE:
            if not line.endswith(b"\n"):
                while True:
                    remainder = stdin.readline(MAX_MCP_LINE + 1)
                    if not remainder or remainder.endswith(b"\n"):
                        break
            write_message(rpc_error(None, -32600, "request line is too large"))
            continue
        if not line.strip():
            continue
        try:
            message = json.loads(line.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            write_message(rpc_error(None, -32700, "parse error"))
            continue
        response = handle_request(message)
        if response is not None:
            try:
                write_message(response)
            except BrokenPipeError:
                return 0
        stdout.flush()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BrokenPipeError:
        raise SystemExit(0)
