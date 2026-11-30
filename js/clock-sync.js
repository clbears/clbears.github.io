// Keeps the header clock (#time) on true time even when the visitor's own
// computer clock is off, as accurately as a web page can.
//
// Measuring one source (the time.gov method)
//   Ask a time server for the time, noting the local clock just before the
//   request goes out and just after the reply arrives. Assume the reply
//   spent half the round trip in transit, so the server read its clock at
//   the midpoint:
//       offset = serverTime − (sent + received) / 2,  give or take half the
//       round trip.
//   Several samples are taken. Each gives a range the true offset must lie
//   in, so the ranges are intersected: what's left is narrower than any one
//   sample. (Should network delays be lopsided enough that they don't all
//   overlap, the single narrowest is used instead.)
//
// Combining sources (the NTP method, Marzullo's algorithm)
//   Each source gives a range the true offset must lie in. The answer is the
//   stretch where the most ranges overlap, and its midpoint is used. Two
//   sources that agree narrow the range further; one that disagrees with
//   the rest is outvoted, so a single broken server can't move the clock.
//   Sources:
//     • time.now     microsecond timestamps
//     • timeapi.io   millisecond timestamps; slower and sometimes down
//     • this site's own server's Date header: whole seconds only, but an
//       independent sanity check that a wildly wrong answer can't pass.
//       Its samples are spaced a fifth of a second apart, so each catches a
//       different moment in the second and together they pin it down to
//       about ±0.1 s.
//   If the sources disagree, the clock is left on the computer's own time.
//
// Keeping time between checks
//   After a check the clock counts forward with performance.now(), the
//   browser's steady timer, not Date.now(), so the computer adjusting or
//   jumping its own clock mid-visit doesn't disturb it. It re-checks every
//   ten minutes while the page is visible; across pages the last result is
//   reused for up to ten minutes (sessionStorage).
//
// Hovering the clock shows the time zone it's displaying and how far off
// the visitor's own clock is (the link's plain title tooltip).
//
// What's left is network jitter: typically a few milliseconds to a few tens
// of milliseconds, about what time.gov achieves. NIST's own time service
// (NTP) can't be reached from a browser, and time.gov has no public
// endpoint.
(function () {
    "use strict";

    if (window.siteClock) return;

    const RECHECK_MS = 10 * 60 * 1000;
    const STORE = "siteClockOffset";

    // "2026-11-30T01:03:06.126460+00:00" → ms since epoch, keeping the
    // fraction (some browsers reject more than three fractional digits).
    function parseIso(text) {
        const m = /^(.*T\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d)$/.exec(text);
        if (!m) return NaN;
        return Date.parse(m[1] + m[3]) + (m[2] ? parseFloat(m[2]) * 1000 : 0);
    }

    const bust = () => "_=" + Date.now() + Math.random().toString(36).slice(2, 6);

    const SOURCES = [
        {
            name: "time.now",
            samples: 8,
            url: () => "https://time.now/developer/api/timezone/Etc/UTC?" + bust(),
            init: { mode: "cors", credentials: "omit" },
            read: async (res) => parseIso((await res.json()).datetime),
            resolution: 0,
        },
        {
            name: "timeapi.io",
            samples: 4,
            url: () => "https://timeapi.io/api/Time/current/zone?timeZone=UTC&" + bust(),
            init: { mode: "cors", credentials: "omit" },
            read: async (res) => parseIso((await res.json()).dateTime + "Z"),
            resolution: 1,
        },
        {
            // The server stamps whole seconds, so the true time is anywhere
            // in the second after the stamp.
            name: "this site's server",
            samples: 6,
            spacing: 210,
            url: () => location.origin + "/js/clock-sync.js?" + bust(),
            init: { method: "HEAD" },
            read: async (res) => Date.parse(res.headers.get("Date")),
            resolution: 1000,
        },
    ];

    // ---- The clock itself: true time = anchor + steady time since ----
    let anchorTime = Date.now();
    let anchorPerf = performance.now();
    const trueNow = () => anchorTime + (performance.now() - anchorPerf);

    function setOffset(offset) {
        anchorPerf = performance.now();
        anchorTime = Date.now() + offset;
    }

    window.siteClock = {
        now: () => new Date(trueNow()),
    };

    // ---- Measuring ----
    async function sample(source) {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 3000);
        const sentAt = Date.now();
        const sent = performance.now();
        let res;
        try {
            res = await fetch(source.url(), { ...source.init, cache: "no-store", signal: abort.signal });
        } finally {
            clearTimeout(timer);
        }
        // Headers are in: the server has already stamped its time.
        const roundTrip = performance.now() - sent;
        if (!res.ok) throw new Error(source.name + " " + res.status);
        const serverTime = await source.read(res);
        if (!isFinite(serverTime)) throw new Error(source.name + " unreadable");
        const mid = sentAt + roundTrip / 2;
        // Range the true offset must lie in.
        return {
            lo: serverTime - mid - roundTrip / 2,
            hi: serverTime + source.resolution - mid + roundTrip / 2,
        };
    }

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    // A source's range — its samples intersected, or the narrowest sample if
    // they don't all overlap — or null if it couldn't be reached.
    async function measure(source) {
        const ranges = [];
        let failures = 0;
        for (let i = 0; i < source.samples && failures < 2; i++) {
            if (i && source.spacing) await wait(source.spacing);
            try {
                ranges.push(await sample(source));
                failures = 0;
            } catch (err) {
                failures++;
            }
        }
        if (!ranges.length) return null;
        const lo = Math.max(...ranges.map((r) => r.lo));
        const hi = Math.min(...ranges.map((r) => r.hi));
        const best = lo <= hi
            ? { lo, hi }
            : ranges.reduce((a, r) => (r.hi - r.lo < a.hi - a.lo ? r : a));
        return { ...best, name: source.name };
    }

    // Marzullo's algorithm: the stretch covered by the most ranges (the
    // narrowest such stretch on a tie), and which sources cover it.
    function agree(ranges) {
        const edges = [];
        ranges.forEach((r) => edges.push({ at: r.lo, step: 1 }, { at: r.hi, step: -1 }));
        edges.sort((a, b) => a.at - b.at || b.step - a.step);
        let count = 0;
        let best = null;
        edges.forEach((edge, i) => {
            count += edge.step;
            const next = edges[i + 1];
            if (edge.step !== 1 || !next) return;
            const width = next.at - edge.at;
            if (!best || count > best.count || (count === best.count && width < best.hi - best.lo)) {
                best = { count, lo: edge.at, hi: next.at };
            }
        });
        if (!best) return null;
        const mid = (best.lo + best.hi) / 2;
        return {
            offset: mid,
            margin: (best.hi - best.lo) / 2,
            sources: ranges.filter((r) => r.lo <= mid && mid <= r.hi).map((r) => r.name),
            count: best.count,
        };
    }

    // ---- Hover text ----
    let status = { state: "checking" };

    function describe() {
        if (status.state === "checking") return "Checking your clock…";
        if (status.state === "unreachable") return "Couldn't reach a time server, so this is your computer's own time.";
        if (status.state === "disagree") return "The time servers disagreed, so this is your computer's own time.";
        const error = Date.now() - trueNow(); // + means the computer is ahead
        const secs = (ms) => (Math.abs(ms) / 1000).toFixed(3) + " s";
        const names = status.sources;
        const list = names.length > 1
            ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] + " agree"
            : "checked against " + names[0];
        if (Math.abs(error) <= status.margin) return `Your clock is right (within ± ${secs(status.margin)}; ${list})`;
        return `Your clock is ${secs(error)} ${error > 0 ? "fast" : "slow"} (± ${secs(status.margin)}; ${list})`;
    }

    // "San Francisco time · Pacific Standard Time (UTC−8)". The clock always
    // shows America/Los_Angeles; the offset is worked out for the moment
    // shown, so it follows daylight saving.
    const ZONE = "America/Los_Angeles";
    function zoneLabel(date) {
        const zoneName = (new Intl.DateTimeFormat("en-US", { timeZone: ZONE, timeZoneName: "long" })
            .formatToParts(date).find((p) => p.type === "timeZoneName") || {}).value;
        const parts = {};
        new Intl.DateTimeFormat("en-US", {
            timeZone: ZONE, hourCycle: "h23",
            year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
        }).formatToParts(date).forEach((p) => { parts[p.type] = Number(p.value); });
        const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
        const minutes = Math.round((wall - Math.floor(date.getTime() / 60000) * 60000) / 60000);
        const sign = minutes < 0 ? "−" : "+";
        const h = Math.floor(Math.abs(minutes) / 60);
        const m = Math.abs(minutes) % 60;
        const utc = "UTC" + sign + h + (m ? ":" + String(m).padStart(2, "0") : "");
        return "San Francisco time · " + (zoneName ? zoneName + " (" + utc + ")" : utc);
    }

    // Worked out at the moment of hovering, so it's always current.
    function wireHover() {
        const node = document.getElementById("time");
        if (!node) return;
        const text = () => zoneLabel(new Date(trueNow())) + "\n" + describe();
        node.title = text();
        node.addEventListener("mouseenter", () => { node.title = text(); });
    }

    // ---- Checking ----
    let lastCheck = 0;

    async function sync() {
        lastCheck = Date.now();
        const ranges = (await Promise.all(SOURCES.map(measure))).filter(Boolean);
        if (!ranges.length) {
            if (status.state === "checking") status = { state: "unreachable" };
            return;
        }
        const result = agree(ranges);
        // With more than one source, at least two must agree.
        if (!result || (ranges.length > 1 && result.count < 2)) {
            if (status.state !== "synced") status = { state: "disagree" };
            return;
        }
        // Only whole-second sources answered and the computer's own time
        // already falls inside their range: correcting to the midpoint could
        // make a good clock worse, so leave it.
        if (result.margin > 250 && result.offset - result.margin <= 0 && 0 <= result.offset + result.margin) {
            result.offset = 0;
        }
        setOffset(result.offset);
        status = { state: "synced", margin: result.margin, sources: result.sources };
        try {
            sessionStorage.setItem(STORE, JSON.stringify({ ...status, offset: result.offset, at: Date.now() }));
        } catch (err) { /* fine without it */ }
    }

    function remembered() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(STORE));
            if (saved && Date.now() - saved.at < RECHECK_MS && isFinite(saved.offset) && saved.sources) return saved;
        } catch (err) { /* storage blocked: just measure */ }
        return null;
    }

    const saved = remembered();
    if (saved) {
        setOffset(saved.offset);
        status = { state: "synced", margin: saved.margin, sources: saved.sources };
        lastCheck = saved.at;
    } else {
        sync();
    }

    // Re-check every ten minutes while the page is being looked at, and on
    // coming back to a tab that's been hidden longer than that.
    const recheck = () => {
        if (document.visibilityState === "visible" && Date.now() - lastCheck >= RECHECK_MS) sync();
    };
    setInterval(recheck, 60 * 1000);
    document.addEventListener("visibilitychange", recheck);

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireHover, { once: true });
    else wireHover();
})();
