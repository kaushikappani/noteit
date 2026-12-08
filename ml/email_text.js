/**
 * Step 2b — convert raw email parts to the exact text the server feeds the
 * model, using the server's own code (services/gmailExpenses/emailText.js and
 * the From-header parser), so training text and production text match.
 *
 *   node email_text.js data/raw_parts.jsonl data/raw_unscrubbed.jsonl
 *
 * Input lines:  {"from": ["Bank <alerts@bank.com>"], "plain": "...", "html": "..."}
 * Output lines: {"text": "...", "sender_domain": "bank.com"}
 * Messages the server would never pass to the model (no parseable sender,
 * lookalike scripts, OTP mail) are dropped here too. Scrub the output next.
 */
const fs = require("fs");
const readline = require("readline");
const { prepareEmailText } = require("../services/gmailExpenses/emailText");
const { parseFromDomain, looksLikeOtp } = require("../services/gmailExpenses/guard");

async function main() {
    const [input, output] = process.argv.slice(2);
    if (!input || !output) {
        console.error("usage: node email_text.js <raw_parts.jsonl> <raw_unscrubbed.jsonl>");
        process.exit(2);
    }
    const out = fs.createWriteStream(output, { encoding: "utf8" });
    const counts = { kept: 0, no_sender: 0, confusable: 0, otp: 0, empty: 0 };
    const lines = readline.createInterface({ input: fs.createReadStream(input, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) {
        if (!line.trim()) continue;
        const raw = JSON.parse(line);
        const senderDomain = parseFromDomain(Array.isArray(raw.from) ? raw.from : [raw.from]);
        if (!senderDomain) { counts.no_sender += 1; continue; }
        const t = prepareEmailText({ plain: raw.plain || "", html: raw.html || "" });
        if (!t.modelText) { counts.empty += 1; continue; }
        if (t.confusable) { counts.confusable += 1; continue; }
        if (looksLikeOtp({ subject: "", texts: [t.plain, t.html] })) { counts.otp += 1; continue; }
        out.write(JSON.stringify({ text: t.modelText, sender_domain: senderDomain }) + "\n");
        counts.kept += 1;
    }
    out.end();
    console.log(JSON.stringify(counts));
}

main().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
