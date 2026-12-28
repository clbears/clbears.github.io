#!/usr/bin/env python3
"""Make a portfolio PDF from the site's project pages.

    python3 tools/portfolio.py                          the starred projects
    python3 tools/portfolio.py tally ledLamp stamp      these, in this order
    python3 tools/portfolio.py --list                   the names to use
    python3 tools/portfolio.py --title "Selected Work" --portrait --a4 -o out.pdf

Uses the files in this folder, so edits show up before they are published.
The layout is css/print.css and js/print.js, the same as printing
projects.html. Needs Google Chrome, and poppler for the final check.
"""
import argparse
import functools
import html
import http.server
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from collections import Counter
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parent.parent
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


def archive():
    """Every dated project in projects.html, as listed: {slug: details}."""
    page = re.sub(r"<!--.*?-->", "", (ROOT / "projects.html").read_text(), flags=re.S)
    found = {}
    for attrs, name in re.findall(r"<a\s([^>]*data-date=[^>]*)>(.*?)</a>", page, re.S):
        get = dict(re.findall(r'([\w-]+)="([^"]*)"', attrs)).get
        found[get("href").split("/")[-1].removesuffix(".html")] = {
            "name": html.unescape(name.strip()),
            "href": get("href"),
            "date": tuple(int(n) for n in get("data-date").split("-")),
            "starred": "important" in get("data-categories", ""),
            "preview": bool(get("data-preview")),
        }
    return found


def expected(project):
    """(words, has a picture) that the project's sheet should show."""
    source = ROOT / project["href"].lstrip("/")
    page = source.read_text() if project["href"].startswith("/") else ""
    page = re.sub(r"<!--.*?-->", "", page, flags=re.S)
    summary = re.search(r'id="projectSummary".*?</div>', page, re.S)
    paragraphs = re.findall(r"<p>(.*?)</p>", summary[0], re.S)[:3] if summary else []
    # print.js leaves out paragraphs that are only a link.
    paragraphs = [p for p in paragraphs if not re.fullmatch(r"\s*<a\b[^>]*>[^<]*</a>\s*", p)]
    text = html.unescape(re.sub(r"<[^>]+>", "", " ".join([project["name"], *paragraphs])))
    hero = re.search(r'id="projectHero".*?</figure>', page, re.S)
    return words(text), project["preview"] or bool(hero and re.search(r"<img|poster=", hero[0]))


def words(text):
    return Counter(re.findall(r"\w+", text))


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256  # Chrome asks for every page and photo at once


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def make_pdf(query, out):
    handler = functools.partial(Quiet, directory=str(ROOT))
    server = Server(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
            subprocess.run(
                [CHROME, "--headless=new", f"--user-data-dir={profile}", "--no-first-run",
                 "--virtual-time-budget=15000", "--no-pdf-header-footer", f"--print-to-pdf={out}",
                 f"http://127.0.0.1:{server.server_port}/projects.html?{urlencode(query)}"],
                check=True, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        server.shutdown()


def problems(pdf, projects):
    """Compare each project's sheet with its page on the site."""
    run = lambda *cmd: subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    # The contents may run over; the projects are always the last pages.
    pages = run("pdftotext", "-layout", str(pdf), "-").split("\f")[:-1]
    first = len(pages) - len(projects)
    if first < 1:
        return [f"only {len(pages)} pages for {len(projects)} projects and a cover"]
    pictured = {int(line.split()[0]) for line in run("pdfimages", "-list", str(pdf)).splitlines()[2:]}
    found = []
    for number, project in enumerate(projects, first + 1):
        want, picture = expected(project)
        # "Online" starts the foot: text below it has run past its space.
        body, foot, _ = pages[number - 1].partition("ONLINE")
        missing = want - words(body)
        if not foot or missing:
            found.append(f"page {number}, {project['name']}: text cut off ({' '.join(list(missing)[:6])})")
        if picture and number not in pictured:
            found.append(f"page {number}, {project['name']}: no picture")
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("projects", nargs="*", help="project names from --list, in the order to print")
    parser.add_argument("--list", action="store_true", help="show the project names and stop")
    parser.add_argument("--title", default="Portfolio")
    parser.add_argument("--portrait", action="store_true", help="instead of landscape")
    parser.add_argument("--a4", action="store_true", help="instead of US Letter")
    parser.add_argument("-o", "--out", type=Path, default=Path.home() / "Downloads" / "Christopher Lam Portfolio.pdf")
    args = parser.parse_args()

    known = archive()
    if args.list:
        for slug, project in known.items():
            print(f"{'★' if project['starred'] else ' '} {slug:36} {project['name']}")
        return
    unknown = [p for p in args.projects if p not in known]
    if unknown:
        sys.exit(f"Not in the projects archive: {', '.join(unknown)}. See --list.")
    if not Path(CHROME).exists():
        sys.exit("Needs Google Chrome in /Applications.")

    # Without a choice: the starred ones, newest first.
    slugs = args.projects or sorted((s for s in known if known[s]["starred"]), key=lambda s: known[s]["date"], reverse=True)
    query = {"printpreview": "", "title": args.title, "projects": ",".join(slugs),
             "sheet": f"{'a4' if args.a4 else 'letter'} {'portrait' if args.portrait else 'landscape'}"}
    out = args.out.expanduser().resolve()
    with tempfile.TemporaryDirectory() as folder:
        draft = Path(folder) / "portfolio.pdf"
        make_pdf(query, draft)
        if not draft.exists():
            sys.exit("Chrome made no PDF.")
        shutil.move(draft, out)
    print(out)

    if not shutil.which("pdftotext"):
        print("Not checked: install poppler for that (brew install poppler).")
        return
    found = problems(out, [known[s] for s in slugs])
    if found:
        sys.exit("Check the PDF:\n  " + "\n  ".join(found))
    print(f"Checked: {len(slugs)} projects, one page each, with their text and pictures.")


if __name__ == "__main__":
    main()
