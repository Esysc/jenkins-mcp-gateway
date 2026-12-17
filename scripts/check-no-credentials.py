#!/usr/bin/env python3

from pathlib import Path
import re
import sys


FORBIDDEN_PATHS = {
    ".env",
    "config/gateway.local.yaml",
}

SECRET_PATTERNS = (
    ("private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    (
        "OAuth credential in URL",
        re.compile(r"https?://(?!user:secret@)[^/\s:@]+:[^/\s@]+@"),
    ),
    (
        "Jenkins credential assignment",
        re.compile(
            r"JENKINS_MCP_CREDENTIAL_[A-Z0-9_]+=(?!"
            r"(?:replace-with-|svc-user\b|jenkins-user\b|jenkins-api-token\b|"
            r"subject-user\b|subject-token\b)"
            r")[^\s\"']+",
            re.IGNORECASE,
        ),
    ),
)


def main(files: list[str]) -> int:
    failures: list[str] = []
    for filename in files:
        relative = Path(filename).as_posix()
        if relative in FORBIDDEN_PATHS:
            failures.append(f"{relative}: local credential file must not be committed")
            continue

        try:
            content = Path(filename).read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue

        for label, pattern in SECRET_PATTERNS:
            if pattern.search(content):
                failures.append(f"{relative}: possible {label}")

    for failure in failures:
        print(failure, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
