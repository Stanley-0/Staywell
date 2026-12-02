"""
app.py
------
Staywell -- Flask web app for the booking.com hotel search bot.

Routes
    /             New frontend (templates/app.html + static/app.js, globe.js, app.css).
                  The page talks to the JSON API below.
    /api/search   JSON API: runs the Selenium scraper and returns results.
    /classic      The original server-rendered page (templates/index.html).

Run locally:
    pip install -r requirements.txt
    python app.py
Then open http://127.0.0.1:5000

Requires Google Chrome + a matching chromedriver available on PATH
(or installed via `webdriver-manager`, see requirements.txt).
"""

from flask import Flask, jsonify, render_template, request

from scraper import search_booking, SUPPORTED_CURRENCIES, SORT_OPTIONS, RESULTS_PER_PAGE

app = Flask(__name__)

SORT_LABELS = {
    "top_picks": "Top picks",
    "price_low_high": "Price: low to high",
    "price_high_low": "Price: high to low",
    "rating_high_low": "Rating: high to low",
}

LIMITS = {"days": (1, 30), "people": (1, 20), "rooms": (1, 10)}


def _int_arg(args, name, default):
    try:
        return int(args.get(name, default))
    except (TypeError, ValueError):
        return default


def _parse_query(args):
    """Read + normalise search params shared by the API and the classic page."""
    currency = args.get("currency", "USD").strip().upper()
    if currency not in SUPPORTED_CURRENCIES:
        currency = "USD"
    sort_by = args.get("sort_by", "top_picks")
    if sort_by not in SORT_OPTIONS:
        sort_by = "top_picks"
    return {
        "location": args.get("location", "").strip(),
        "days": _int_arg(args, "days", 3),
        "people": _int_arg(args, "people", 2),
        "rooms": _int_arg(args, "rooms", 1),
        "currency": currency,
        "sort_by": sort_by,
        "page": max(_int_arg(args, "page", 1), 1),
    }


def _validate(q):
    if not q["location"]:
        return "Please enter a location."
    for key, (lo, hi) in LIMITS.items():
        if not lo <= q[key] <= hi:
            return f"{key.capitalize()} must be between {lo} and {hi}."
    if q["rooms"] > q["people"]:
        return "You need at least one guest per room."
    return None


@app.route("/")
def home():
    return render_template(
        "app.html",
        currencies=SUPPORTED_CURRENCIES,
        default_currency="USD",
        sort_labels=SORT_LABELS,
    )


@app.route("/api/search")
def api_search():
    q = _parse_query(request.args)
    error = _validate(q)
    if error:
        return jsonify({"error": error}), 400

    try:
        results = search_booking(
            location=q["location"],
            days=q["days"],
            people=q["people"],
            rooms=q["rooms"],
            currency=q["currency"],
            sort_by=q["sort_by"],
            page=q["page"],
        )
    except Exception as exc:  # surface scraper failures to the UI
        return jsonify({"error": f"Search failed: {exc}"}), 502

    message = None
    if not results:
        message = (
            "No more results -- try the previous page."
            if q["page"] > 1
            else "No results found -- either there's no availability for that search, "
                 "or booking.com's layout changed and the scraper's selectors need updating."
        )

    return jsonify({
        "query": q,
        "results": results,
        "page": q["page"],
        "per_page": RESULTS_PER_PAGE,
        "has_next": len(results) == RESULTS_PER_PAGE,
        "message": message,
    })


@app.route("/classic", methods=["GET"])
def classic():
    q = _parse_query(request.args)
    form_values = {k: q[k] for k in ("location", "days", "people", "rooms", "currency", "sort_by")}
    page = q["page"]
    results, error = None, None
    searched = bool(q["location"])

    if searched:
        error = _validate(q)
        if not error:
            try:
                results = search_booking(
                    location=q["location"], days=q["days"], people=q["people"],
                    rooms=q["rooms"], currency=q["currency"], sort_by=q["sort_by"], page=page,
                )
                if not results:
                    error = (
                        "No more results on this page -- try going back to the previous page."
                        if page > 1 else
                        "No results found -- either there's no availability for that search, "
                        "or booking.com's page layout has changed and the scraper's selectors need updating."
                    )
            except Exception as exc:
                error = f"Search failed: {exc}"

    return render_template(
        "index.html",
        results=results,
        error=error,
        form_values=form_values,
        currencies=SUPPORTED_CURRENCIES,
        sort_labels=SORT_LABELS,
        page=page,
        has_results=bool(results),
        has_next=bool(results) and len(results) == RESULTS_PER_PAGE,
        searched=searched,
    )


def _lan_ip():
    """Best-guess LAN address of this computer, so a phone on the same Wi-Fi can connect."""
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packets are sent
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


if __name__ == "__main__":
    import sys
    port = 5000
    if "--lan" in sys.argv:
        # Reachable from other devices on your Wi-Fi (e.g. your phone).
        # Debug mode stays OFF here: Flask's debugger allows running code and
        # must never be exposed to the network.
        print(f"\n  Staywell on your phone: http://{_lan_ip()}:{port}  (same Wi-Fi)\n")
        app.run(host="0.0.0.0", port=port, debug=False, threaded=True)
    else:
        # Local only (this computer); debug on for development.
        app.run(port=port, debug=True, threaded=True)
