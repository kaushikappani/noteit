/**
 * Turn an email's plain-text / HTML parts into normalised text for the guard
 * and the model. No extraction happens here.
 */
const cheerio = require("cheerio");

const MAX_TEXT_CHARS = 20000;

const BLOCK_TAGS = "p,div,tr,li,ul,ol,table,tbody,thead,section,article,header,footer,h1,h2,h3,h4,h5,h6,blockquote,pre,hr";

// Zero-width and bidi/format characters used to hide or split words ("O​TP").
const INVISIBLE_RE = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

const HIDDEN_STYLE_RE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|max-height\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])/i;

function htmlToText(html) {
    if (!html) return "";
    const $ = cheerio.load(String(html).slice(0, 400000));
    $("script,style,head,noscript,template,svg,iframe,object,img,title,meta,link").remove();
    $("[hidden],[aria-hidden='true']").remove();
    $("[style]").each((_, el) => {
        if (HIDDEN_STYLE_RE.test($(el).attr("style") || "")) $(el).remove();
    });
    $("br").replaceWith("\n");
    $("td,th").append(" ");
    $(BLOCK_TAGS).append("\n");
    return $.root().text(); // entities are decoded by cheerio
}

function normalise(text) {
    return String(text || "")
        .normalize("NFKC")
        .replace(INVISIBLE_RE, "")
        .replace(CONTROL_RE, " ")
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t\f\v  -   　]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, MAX_TEXT_CHARS);
}

// Greek and Cyrillic letters look like Latin ones ("ОТР" in Cyrillic). Indian
// scripts are fine — they cannot impersonate Latin keywords.
const CONFUSABLE_SCRIPT_RE = /[Ͱ-ϿЀ-ԯᴀ-ᵿ]/;

/**
 * @returns {{ plain: string, html: string, modelText: string, confusable: boolean }}
 *   plain/html — each part normalised (the OTP guard checks both);
 *   modelText  — the text the model reads (plain part if useful, else the HTML's text).
 */
function prepareEmailText({ plain, html }) {
    const plainText = normalise(plain);
    const htmlText = normalise(htmlToText(html));
    const modelText = plainText.length >= 40 ? plainText : htmlText || plainText;
    return {
        plain: plainText,
        html: htmlText,
        modelText,
        confusable: CONFUSABLE_SCRIPT_RE.test(plainText) || CONFUSABLE_SCRIPT_RE.test(htmlText),
    };
}

module.exports = { prepareEmailText, htmlToText, normalise };
