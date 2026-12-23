/**
 * Pictures for Discover stories: the preview picture an article names for itself (og:image, what
 * chat apps show when a link is shared). Only its address is kept; the reader's browser loads it.
 *
 * The addresses come from an AI, so they are fetched as strangers': https only, a few redirects,
 * a short time and little data, and never anything on a private network, whatever the name
 * resolves to at the moment of connecting.
 */
const axios = require("axios");
const cheerio = require("cheerio");
const dns = require("dns");
const https = require("https");
const net = require("net");
const { cleanUrl, IMAGE_URL_CHARS } = require("../../functions/discover");

const TIMEOUT_MS = 6000;
const HEAD_BYTES = 600 * 1024; // the tags are in the page's head; some sites have a very long one
const MAX_REDIRECTS = 4;
const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; NoteIt link preview)", "Accept-Language": "en" };
// A site's logo, banner or stand-in says nothing about the story.
const GENERIC = /(logo|favicon|placeholder|default|fallback|blank|avatar|sprite|og-?(image|sections?)|poster-\d+x\d+)[^/]*$|\/themes?\//i;

const inside = new net.BlockList();
for (const [ip, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) inside.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [["::", 127], ["64:ff9b::", 96], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) inside.addSubnet(ip, bits, "ipv6");
const isInside = ({ address, family }) => inside.check(address, family === 6 ? "ipv6" : "ipv4");

/** The connection's own name lookup, so the address that was checked is the one connected to. */
function lookup(hostname, options, callback) {
    dns.lookup(hostname, { ...options, all: true }, (err, found) => {
        if (err) return callback(err);
        if (!found.length || found.some(isInside)) return callback(new Error(`refused: ${hostname} is not a public address`));
        return options.all ? callback(null, found) : callback(null, found[0].address, found[0].family);
    });
}
const agent = new https.Agent({ lookup });

// A number for a host skips the lookup above, so names only.
const isPublicName = (protocol, hostname) => protocol === "https:" && !net.isIP(String(hostname).replace(/^\[|\]$/g, ""));

/** A response whose body hasn't been read yet. */
function open(url) {
    const { protocol, hostname } = new URL(url);
    if (!isPublicName(protocol, hostname)) throw new Error("refused: not a public https address");
    return axios.get(url, {
        responseType: "stream",
        headers: HEADERS,
        httpsAgent: agent,
        proxy: false,
        maxRedirects: MAX_REDIRECTS,
        beforeRedirect: (to) => {
            if (!isPublicName(to.protocol, to.hostname)) throw new Error("refused: redirected to an address that isn't public https");
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
}

/** The start of an HTML page, up to the end of its head. */
async function readHead(stream) {
    const parts = [];
    let size = 0;
    for await (const part of stream) {
        parts.push(part);
        size += part.length;
        if (size >= HEAD_BYTES || part.includes("</head>")) break; // leaving the loop closes the connection
    }
    return Buffer.concat(parts).toString("utf8");
}

/** The picture an article names for itself, or null. */
async function pictureOf(url) {
    try {
        const res = await open(url);
        if (!/html/i.test(res.headers["content-type"] || "")) {
            res.data.destroy();
            return null;
        }
        const $ = cheerio.load(await readHead(res.data));
        const meta = (name) => $(`meta[property="${name}"], meta[name="${name}"]`).first().attr("content");
        const width = Number(meta("og:image:width"));
        if (width && width < 300) return null;
        const named = meta("og:image:secure_url") || meta("og:image") || meta("og:image:url") || meta("twitter:image") || meta("twitter:image:src");
        if (!named) return null;
        const final = (res.request && res.request.res && res.request.res.responseUrl) || url; // after redirects
        const picture = cleanUrl(new URL(named.trim(), final).href, IMAGE_URL_CHARS);
        return picture && !GENERIC.test(new URL(picture).pathname) ? picture : null;
    } catch (e) {
        return null; // a story without a picture is still a story
    }
}

/** Does this address give a picture? AIs sometimes name one that isn't there. */
async function isPicture(url) {
    try {
        const res = await open(url);
        res.data.destroy();
        return /^image\//i.test(res.headers["content-type"] || "");
    } catch (e) {
        return false;
    }
}

/** The stories with a picture for each that has one to show. Takes a few seconds at most. */
async function withPictures(stories) {
    const found = await Promise.all(stories.map(async (s) => {
        if (s.type !== "story" || !s.source) return s.image;
        if (s.image && (await isPicture(s.image))) return s.image;
        return (await pictureOf(s.source.url)) || s.image;
    }));
    // The same picture on two stories is the site's, not the story's.
    const count = new Map();
    found.forEach((p) => p && count.set(p, (count.get(p) || 0) + 1));
    return stories.map(({ image, ...s }, i) => (found[i] && count.get(found[i]) === 1 ? { ...s, image: found[i] } : s));
}

module.exports = { withPictures, pictureOf, isPicture };
