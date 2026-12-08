"""
Step 2a — pull the raw parts out of a Google Takeout mailbox export.

Export only the label(s) holding your bank/card/UPI alerts in Takeout
(Mail → "Select labels") to keep this small. Standard library only.

    python mbox_extract.py "Takeout/Mail/Bank alerts.mbox" data/raw_parts.jsonl

Writes one JSON object per message: {"from", "plain", "html"}. Then run
`node email_text.js data/raw_parts.jsonl data/raw_unscrubbed.jsonl`, which
converts them with the SAME code the server uses, then scrub (README step 3).
The output files contain real financial mail: keep them inside ml/data/
(gitignored) on encrypted storage, and delete them when done.
"""
import argparse
import json
import mailbox
import os
from email import policy
from email.parser import BytesParser

MAX_PART_CHARS = 200_000  # same budget as the server's fetch


def part_text(part):
    try:
        return part.get_content()[:MAX_PART_CHARS]
    except Exception:
        payload = part.get_payload(decode=True) or b""
        return payload.decode(part.get_content_charset() or "utf-8", errors="replace")[:MAX_PART_CHARS]


def bodies(msg):
    plain, html = "", ""
    for part in msg.walk():
        if part.is_multipart() or part.get_filename():
            continue
        ctype = part.get_content_type()
        if ctype == "text/plain" and not plain:
            plain = part_text(part)
        elif ctype == "text/html" and not html:
            html = part_text(part)
    return plain, html


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mbox")
    ap.add_argument("out")
    ap.add_argument("--max", type=int, default=0, help="stop after N messages (0 = all)")
    args = ap.parse_args()

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    box = mailbox.mbox(args.mbox, factory=lambda f: BytesParser(policy=policy.default).parse(f))
    n = 0
    with open(args.out, "w", encoding="utf-8") as out:
        for msg in box:
            if msg is None:
                continue
            plain, html = bodies(msg)
            if not plain and not html:
                continue
            froms = msg.get_all("From") or []
            out.write(json.dumps({"from": [str(f) for f in froms], "plain": plain, "html": html}, ensure_ascii=False) + "\n")
            n += 1
            if args.max and n >= args.max:
                break
    print(f"wrote {n} messages to {args.out}")


if __name__ == "__main__":
    main()
