#!/usr/bin/env python3
"""Bounded chunked upload via the official CLI's Jupyter Contents client."""
import base64
import json
from pathlib import Path
import sys

def upload(config, session, source, remote):
    from colab_cli.contents import ContentsClient
    from colab_cli.state import SessionState

    state = json.loads(Path(config).read_text())[session]
    client = ContentsClient(SessionState(**state))
    # The official upload command encodes the entire file in one request.
    # Jupyter Contents supports numbered chunks, with -1 marking the last.
    with Path(source).open("rb") as stream:
        current = stream.read(1024 * 1024)
        index = 1
        while True:
            following = stream.read(1024 * 1024)
            payload = {"name": Path(remote).name, "path": remote, "type": "file",
                       "format": "base64", "content": base64.b64encode(current).decode("ascii")}
            if index > 1 or following:
                payload["chunk"] = index if following else -1
            client._request("PUT", remote, json_data=payload)
            if not following:
                break
            current = following
            index += 1
    print("[colab] Source snapshot uploaded.")


if __name__ == "__main__":
    try:
        upload(*sys.argv[1:])
    except Exception as error:
        # HTTP exception URLs may carry runtime proxy tokens; never print them.
        print(f"[colab-upload] Upload failed ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
