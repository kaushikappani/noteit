#!/usr/bin/env python
"""Generate synthetic bank / card / UPI emails with exact labels.

Why: FinEE is short SMS text with only the amount labelled. It has no
statements, failed or pending payments, bill payments, receipts or promos, and
no merchant / balance / limit / date / reference labels. A model trained on it
alone drafts statements and failed payments and never finds a merchant. These
generated emails cover every transaction type and every entity type, labelled
exactly as LABELING_GUIDE.md says. Every entity type is marked as labelled, so
the model also learns what is NOT an entity.

This only makes TRAINING DATA. Nothing here runs on the server: production
still reads emails with the model alone. Banks and merchants are public names;
people are made-up names; numbers are random. No real email is used.

    python synth_emails.py --n 10000 --out data/synth_emails.jsonl

Template mini-language (see render()):
    [a|b|c]            pick one at random (nestable; an empty option = optional)
    {slot}             unlabelled value from the context
    {LABEL}            labelled value: LABEL is an entity type, value from context
    {LABEL__x}         labelled value stored under "LABEL__x" (several per email)
    {LABEL=literal}    labelled literal text, e.g. {PAYMENT_METHOD=UPI}
"""

import argparse
import collections
import datetime
import math
import os
import random
import re
import sys

import data as data_lib
from labels import ENTITY_TYPES, TYPE_LABELS
from textutil import normalize_text

ENTITY_SET = set(ENTITY_TYPES)
CHOICE_RE = re.compile(r"\[([^\[\]]*)\]")
SLOT_RE = re.compile(r"\{(\w+)(?:=([^{}]*))?\}")


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------
def render(template, ctx, rng):
    """Resolve choices, then slots. Returns (text, spans)."""
    s = template
    while True:
        m = CHOICE_RE.search(s)
        if not m:
            break
        s = s[:m.start()] + rng.choice(m.group(1).split("|")) + s[m.end():]
    out, spans, pos, last = [], [], 0, 0
    for m in SLOT_RE.finditer(s):
        lit = s[last:m.start()]
        out.append(lit)
        pos += len(lit)
        name, literal = m.group(1), m.group(2)
        label = name.split("__")[0]
        if literal is not None:
            if label not in ENTITY_SET:
                raise ValueError(f"literal slot needs an entity label: {name}")
            value = literal
        else:
            if name not in ctx:
                raise KeyError(f"template slot {name!r} missing from context")
            value = ctx[name]
        if label in ENTITY_SET and value:
            spans.append({"start": pos, "end": pos + len(value), "label": label})
        out.append(value)
        pos += len(value)
        last = m.end()
    out.append(s[last:])
    return "".join(out), spans


# ---------------------------------------------------------------------------
# Vocabulary (public names; people are invented)
# ---------------------------------------------------------------------------
BANKS = [
    # (names as written, domain, app, phone)
    (["HDFC Bank", "HDFC BANK", "HDFC"], "hdfcbank.net", "HDFC Bank MobileBanking", "1800 202 6161"),
    (["ICICI Bank", "ICICI BANK", "ICICI"], "icicibank.com", "iMobile Pay", "1800 1080"),
    (["SBI", "State Bank of India", "SBI Card"], "sbi.co.in", "YONO SBI", "1800 1234"),
    (["Axis Bank", "AXIS BANK", "Axis"], "axisbank.com", "Axis Mobile", "1860 419 5555"),
    (["Kotak Mahindra Bank", "Kotak Bank", "Kotak"], "kotak.com", "Kotak811", "1860 266 2666"),
    (["Yes Bank", "YES BANK"], "yesbank.in", "YES Mobile", "1800 1200"),
    (["IndusInd Bank", "INDUSIND BANK"], "indusind.com", "IndusMobile", "1860 267 7777"),
    (["IDFC FIRST Bank", "IDFC First Bank"], "idfcfirstbank.com", "IDFC FIRST Bank app", "1800 10 888"),
    (["AU Small Finance Bank", "AU Bank"], "aubank.in", "AU 0101", "1800 1200 1200"),
    (["Federal Bank", "FEDERAL BANK"], "federalbank.co.in", "FedMobile", "1800 425 1199"),
    (["Canara Bank", "CANARA BANK"], "canarabank.com", "Canara ai1", "1800 1030"),
    (["Punjab National Bank", "PNB"], "pnb.co.in", "PNB ONE", "1800 1800"),
    (["Bank of Baroda", "BOB"], "bankofbaroda.co.in", "bob World", "1800 5700"),
    (["Union Bank of India", "Union Bank"], "unionbankofindia.co.in", "Vyom", "1800 22 2244"),
    (["RBL Bank", "RBL BANK"], "rblbank.com", "RBL MoBank", "1800 121 9050"),
    (["HSBC", "HSBC India"], "hsbc.co.in", "HSBC India app", "1800 266 3456"),
    (["Standard Chartered", "StanChart"], "sc.com", "SC Mobile", "1800 345 1000"),
    (["American Express", "Amex"], "americanexpress.com", "Amex app", "1800 419 1030"),
    (["OneCard"], "getonecard.app", "OneCard app", "1800 210 9111"),
    (["Airtel Payments Bank"], "airtelbank.com", "Airtel Thanks", "400"),
    (["Paytm Payments Bank"], "paytmbank.com", "Paytm", "0120 4456 456"),
    (["Bank of India", "BOI"], "bankofindia.co.in", "BOI Mobile", "1800 103 1906"),
    (["Indian Bank"], "indianbank.in", "IndOASIS", "1800 425 00000"),
    (["IDBI Bank"], "idbibank.co.in", "IDBI GO Mobile+", "1800 209 4324"),
]

FIRST = ["Amit", "Priya", "Rahul", "Sneha", "Vikram", "Anjali", "Suresh", "Kavya", "Arjun", "Divya", "Rohan",
         "Meera", "Karthik", "Pooja", "Sanjay", "Lakshmi", "Nikhil", "Ananya", "Prakash", "Swathi", "Manoj",
         "Deepa", "Harish", "Neha", "Ravi", "Shruti", "Aditya", "Bhavana", "Ganesh", "Nisha", "Venkat",
         "Farhan", "Ayesha", "Gurpreet", "Simran", "Joseph", "Mary", "Tenzin", "Arunima", "Siddharth"]
LAST = ["Sharma", "Verma", "Reddy", "Iyer", "Nair", "Patel", "Gupta", "Rao", "Kumar", "Singh", "Das", "Menon",
        "Joshi", "Kulkarni", "Chowdhury", "Agarwal", "Pillai", "Naidu", "Mishra", "Bose", "Khan", "Fernandes",
        "Gill", "Hegde", "Shetty", "Banerjee", "Yadav", "Pandey", "Thomas", "Mehta"]

# (names as written, vpa or None, category)
MERCHANTS = {
    "Food": [
        (["SWIGGY", "Swiggy", "SWIGGY LIMITED", "Bundl Technologies"], "swiggy@icici"),
        (["ZOMATO", "Zomato", "ZOMATO LTD", "Zomato Limited"], "zomato@hdfcbank"),
        (["DOMINOS PIZZA", "Domino's Pizza", "JUBILANT FOODWORKS"], "dominos@ybl"),
        (["MCDONALDS", "McDonald's", "HARDCASTLE RESTAURANTS"], None),
        (["KFC", "KFC INDIA", "Devyani International"], None),
        (["STARBUCKS", "Tata Starbucks", "STARBUCKS COFFEE"], None),
        (["CHAAYOS", "Chaayos"], None),
        (["HALDIRAMS", "Haldiram's"], None),
        (["BURGER KING", "Burger King India"], None),
        (["PIZZA HUT"], None),
        (["EATSURE", "EatSure"], "eatsure@axl"),
        (["BEHROUZ BIRYANI"], None),
        (["PARADISE BIRYANI", "Paradise Food Court"], None),
        (["MEGHANA FOODS"], None),
        (["THIRD WAVE COFFEE"], None),
        (["CAFE COFFEE DAY", "CCD"], None),
        (["BASKIN ROBBINS"], None),
        (["WOW MOMO"], None),
        (["BARBEQUE NATION"], None),
        (["A2B ADYAR ANANDA BHAVAN"], None),
    ],
    "Needs": [
        (["DMART", "AVENUE SUPERMARTS", "D Mart"], None),
        (["BIGBASKET", "BigBasket", "SUPERMARKET GROCERY SUPPLIES"], "bigbasket@hdfcbank"),
        (["BLINKIT", "Blinkit", "GROFERS INDIA"], "blinkit@hdfcbank"),
        (["ZEPTO", "Zepto", "KIRANAKART TECHNOLOGIES"], "zepto@ybl"),
        (["SWIGGY INSTAMART", "Instamart"], "instamart@icici"),
        (["RELIANCE SMART", "RELIANCE RETAIL", "JIOMART"], None),
        (["MORE SUPERMARKET", "More Retail"], None),
        (["SPENCERS RETAIL"], None),
        (["APOLLO PHARMACY", "Apollo Pharmacy"], None),
        (["MEDPLUS", "MedPlus Health"], None),
        (["PHARMEASY", "PharmEasy"], "pharmeasy@icici"),
        (["TATA 1MG", "1mg Technologies"], None),
        (["NETMEDS"], None),
        (["INDIAN OIL", "IOCL PETROL PUMP"], None),
        (["HP PETROL PUMP", "HPCL"], None),
        (["BHARAT PETROLEUM", "BPCL FUEL"], None),
        (["SHELL INDIA"], None),
        (["AIRTEL", "Bharti Airtel", "AIRTEL PREPAID"], "airtel@paytm"),
        (["JIO", "Reliance Jio", "JIO PREPAID"], "jio@sbi"),
        (["VI", "Vodafone Idea"], None),
        (["ACT FIBERNET", "ACT Broadband"], None),
        (["TATA PLAY"], None),
        (["BESCOM"], None),
        (["TSSPDCL"], None),
        (["MSEDCL"], None),
        (["TATA POWER", "Tata Power DDL"], None),
        (["ADANI ELECTRICITY"], None),
        (["INDANE GAS", "Indane"], None),
        (["BWSSB"], None),
        (["UBER", "UBER INDIA", "Uber Rides"], "uber@icici"),
        (["OLA", "ANI TECHNOLOGIES", "Ola Cabs"], "olacabs@ybl"),
        (["RAPIDO", "Roppen Transportation"], "rapido@axl"),
        (["NAMMA YATRI"], None),
        (["DELHI METRO RAIL", "BMRCL"], None),
        (["LIC OF INDIA", "Life Insurance Corporation"], None),
        (["STAR HEALTH INSURANCE"], None),
        (["MANIPAL HOSPITALS"], None),
        (["APOLLO HOSPITALS"], None),
    ],
    "Wants": [
        (["AMAZON", "Amazon", "AMAZON PAY INDIA", "Amazon Seller Services", "AMAZON IN"], "amazon@apl"),
        (["FLIPKART", "Flipkart", "FLIPKART INTERNET"], "flipkart@axisbank"),
        (["MYNTRA", "Myntra Designs"], "myntra@icici"),
        (["AJIO", "Reliance Ajio"], None),
        (["NYKAA", "NYKAA E RETAIL", "FSN E-Commerce"], None),
        (["MEESHO"], None),
        (["BOOKMYSHOW", "BookMyShow", "BIGTREE ENTERTAINMENT"], "bookmyshow@hdfcbank"),
        (["PVR INOX", "PVR CINEMAS"], None),
        (["NETFLIX", "NETFLIX.COM", "Netflix Entertainment Services"], None),
        (["SPOTIFY", "Spotify India"], None),
        (["PRIME VIDEO", "AMAZON PRIME"], None),
        (["JIOHOTSTAR", "Hotstar"], None),
        (["YOUTUBE PREMIUM", "GOOGLE YOUTUBE"], None),
        (["MAKEMYTRIP", "MakeMyTrip"], "makemytrip@icici"),
        (["GOIBIBO"], None),
        (["INDIGO", "InterGlobe Aviation"], None),
        (["AIR INDIA"], None),
        (["CROMA", "Infiniti Retail"], None),
        (["RELIANCE DIGITAL"], None),
        (["DECATHLON SPORTS", "Decathlon"], None),
        (["IKEA INDIA"], None),
        (["LIFESTYLE STORES"], None),
        (["ZARA INDIA"], None),
        (["H&M INDIA"], None),
        (["APPLE SERVICES", "APPLE.COM/BILL"], None),
        (["STEAM GAMES"], None),
        (["AIRBNB"], None),
        (["OYO ROOMS"], None),
        (["LENSKART"], None),
        (["TANISHQ"], None),
        (["CULTFIT", "Cult.fit"], None),
    ],
    "Investments": [
        (["ZERODHA", "Zerodha Broking", "ZERODHA BROKING LTD"], "zerodha@hdfcbank"),
        (["GROWW", "Groww", "NEXTBILLION TECHNOLOGY"], "groww@axisbank"),
        (["UPSTOX", "RKSV Securities"], None),
        (["ANGEL ONE", "Angel Broking"], None),
        (["KUVERA"], None),
        (["PAYTM MONEY"], None),
        (["INDMONEY"], None),
        (["ICICI PRUDENTIAL MF", "ICICI Prudential Mutual Fund"], None),
        (["SBI MUTUAL FUND", "SBI MF"], None),
        (["HDFC MUTUAL FUND", "HDFC MF"], None),
        (["NPS TRUST", "NPS"], None),
        (["CAMS"], None),
        (["KFINTECH"], None),
        (["SAFEGOLD", "Digital Gold"], None),
    ],
}

# Made-up local businesses: the words carry the category signal.
LOCAL_WORDS = ["Sri Sai", "Balaji", "Ganesh", "Lakshmi", "New", "Royal", "Green", "City", "Annapurna", "Krishna",
               "Om", "Shree", "Star", "Fresh", "Galaxy", "Sagar", "Metro", "Sunrise", "Classic", "Delhi"]
LOCAL_KINDS = {
    "Food": ["RESTAURANT", "CAFE", "BAKERY", "DHABA", "SWEETS", "BIRYANI HOUSE", "TIFFINS", "FAST FOOD",
             "FAMILY RESTAURANT", "JUICE CENTRE", "MESS", "KITCHEN"],
    "Needs": ["KIRANA STORE", "MEDICALS", "PHARMACY", "GENERAL STORES", "FUEL STATION", "SUPERMARKET",
              "HOSPITAL", "CLINIC", "DIAGNOSTICS", "VEGETABLES", "PROVISION STORE", "MILK DAIRY"],
    "Wants": ["FASHION", "SALON", "ELECTRONICS", "TRAVELS", "RESORT", "BOUTIQUE", "FOOTWEAR", "GIFT SHOP",
              "SPA", "MOBILES", "SPORTS", "BOOK STORE"],
}

FUNDS = ["Parag Parikh Flexi Cap Fund", "Axis Bluechip Fund", "Mirae Asset Large Cap Fund", "UTI Nifty 50 Index Fund",
         "HDFC Mid-Cap Opportunities Fund", "SBI Small Cap Fund", "ICICI Prudential Balanced Advantage Fund",
         "Nippon India Small Cap Fund", "Kotak Emerging Equity Fund", "Quant Active Fund", "Motilal Oswal Nasdaq 100 FOF"]
STOCKS = ["RELIANCE", "TCS", "INFY", "HDFCBANK", "ITC", "TATAMOTORS", "SBIN", "BHARTIARTL", "LT", "ASIANPAINT"]
UPI_HANDLES = ["okaxis", "okhdfcbank", "okicici", "oksbi", "ybl", "paytm", "ibl", "axl", "upi", "apl"]
UPI_APPS = ["Google Pay", "GPay", "PhonePe", "Paytm", "BHIM", "CRED", "Amazon Pay", "WhatsApp Pay", "Navi"]
PROMO_TARGETS = ["Swiggy", "Zomato", "Amazon", "Flipkart", "Myntra", "BookMyShow", "MakeMyTrip", "Uber", "BigBasket"]


# ---------------------------------------------------------------------------
# Value formatting
# ---------------------------------------------------------------------------
def group_indian(n):
    s = str(n)
    if len(s) <= 3:
        return s
    head, tail = s[:-3], s[-3:]
    parts = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return ",".join(parts) + "," + tail


def group_western(n):
    return f"{n:,}"


class Money:
    """One number style per email (banks are consistent within a message)."""

    def __init__(self, rng):
        self.rng = rng
        self.group = rng.choices([group_indian, group_western, str], weights=[60, 15, 25])[0]
        self.decimals = rng.random() < 0.75

    def __call__(self, lo, hi, round_to=None):
        rng = self.rng
        v = math.exp(rng.uniform(math.log(lo), math.log(hi)))
        if round_to:
            v = max(round_to, round(v / round_to) * round_to)
        elif rng.random() < 0.3:
            v = round(v)
        whole = int(v)
        paise = int(round((v - whole) * 100)) % 100
        s = self.group(whole)
        if self.decimals or paise:
            s += f".{paise:02d}"
        return s


CURRENCIES = ["Rs.", "Rs. ", "Rs ", "INR ", "INR", "₹", "₹ ", "Rs.", "INR ", "Rs."]


def date_formats(d):
    day = d.day
    return [
        d.strftime("%d-%m-%y"), d.strftime("%d-%m-%Y"), d.strftime("%d/%m/%Y"), d.strftime("%d/%m/%y"),
        d.strftime("%d-%b-%y"), d.strftime("%d-%b-%Y"), d.strftime("%d %b %Y"), d.strftime("%b %d, %Y"),
        f"{day} {d.strftime('%B %Y')}", d.strftime("%Y-%m-%d"), d.strftime("%d%b%y"),
        d.strftime("%d-%b-%Y").upper(), d.strftime("%d.%m.%Y"), f"{day} {d.strftime('%b %Y')}",
        d.strftime("%d-%b-%y").upper(),
    ]


def fmt_time(rng):
    h, m, s = rng.randrange(24), rng.randrange(60), rng.randrange(60)
    return rng.choice([f"{h:02d}:{m:02d}:{s:02d}", f"{h:02d}:{m:02d}", f"{(h % 12) or 12:02d}:{m:02d} {'AM' if h < 12 else 'PM'}",
                       f"{h:02d}:{m:02d}:{s:02d} IST", f"{h:02d}:{m:02d} hrs"])


def digits(rng, n):
    return "".join(str(rng.randrange(10)) for _ in range(n))


def mask(rng, last4=None):
    last4 = last4 or digits(rng, 4)
    return rng.choice(["XX", "XXXX", "XXXXXXXX", "xx", "**", "*", "X", "XXXXXXXXXXXX", "XXXX XXXX XXXX "]) + last4, last4


def reference(rng):
    r = rng.random()
    if r < 0.45:
        ref = digits(rng, 12)
    elif r < 0.6:
        ref = rng.choice(["N", "HDFCN", "SBIN", "UTIB", "ICIC", "KKBK"]) + digits(rng, rng.choice([10, 12, 14]))
    elif r < 0.75:
        ref = rng.choice(["T", "TXN", "OD", "ORD", "PAY", "AXI"]) + digits(rng, rng.choice([8, 10, 14]))
    else:
        ref = digits(rng, rng.choice([6, 8, 10, 16]))
    if rng.random() < 0.25 and len(ref) > 8:  # scrubbed style, as in labelled real emails
        ref = "X" * (len(ref) - 4) + ref[-4:]
    return ref


def person(rng):
    first, last = rng.choice(FIRST), rng.choice(LAST)
    name = rng.choice([f"{first} {last}", f"{first.upper()} {last.upper()}", f"{first} {last[0]}", f"{first.upper()}"])
    vpa = rng.choice([f"{first.lower()}.{last.lower()}", f"{first.lower()}{last[0].lower()}", f"{first.lower()}{rng.randrange(10, 999)}",
                      f"{digits(rng, 2)}XXXXXX{digits(rng, 2)}"]) + "@" + rng.choice(UPI_HANDLES)
    return name, vpa


def pick_merchant(rng, category=None, local_p=0.25):
    category = category or rng.choices(["Food", "Needs", "Wants", "Investments"], weights=[30, 35, 30, 5])[0]
    if category in LOCAL_KINDS and rng.random() < local_p:
        name = f"{rng.choice(LOCAL_WORDS).upper()} {rng.choice(LOCAL_KINDS[category])}"
        if rng.random() < 0.3:
            name = name.title()
        vpa = f"{name.split()[0].lower()}{rng.randrange(100, 9999)}@{rng.choice(UPI_HANDLES)}"
        return name, vpa, category
    names, vpa = rng.choice(MERCHANTS[category])
    name = rng.choice(names)
    if vpa is None:
        vpa = f"{re.sub(r'[^a-z]', '', name.lower())[:12] or 'merchant'}@{rng.choice(['icici', 'hdfcbank', 'ybl', 'axisbank', 'paytm'])}"
    return name, vpa, category


def make_ctx(rng):
    names, domain, app, phone = rng.choice(BANKS)
    money = Money(rng)
    d = datetime.date(2025, 1, 1) + datetime.timedelta(days=rng.randrange(0, 900))
    dues = d + datetime.timedelta(days=rng.randrange(5, 25))
    card, last4 = mask(rng)
    acct, acct4 = mask(rng)
    acct2, _ = mask(rng)
    user_first, user_last = rng.choice(FIRST), rng.choice(LAST)
    pname, pvpa = person(rng)
    mname, mvpa, mcat = pick_merchant(rng)
    limit_total = money(20000, 800000, round_to=1000)
    ctx = {
        "BANK_NAME": rng.choice(names),
        "BANK_NAME__2": rng.choice(names),
        "domain": domain, "app": app, "phone": phone,
        "site": "www." + domain if not domain.startswith("www.") else domain,
        "cur": rng.choice(CURRENCIES),
        "TRANSACTION_AMOUNT": money(10, 60000),
        "AVAILABLE_BALANCE": money(100, 500000),
        "AVAILABLE_CREDIT_LIMIT": money(1000, 700000),
        "TOTAL_CREDIT_LIMIT": limit_total,
        "big_amount": money(15000, 400000),
        "TRANSACTION_AMOUNT__salary": money(15000, 400000, round_to=100),
        "due": money(500, 150000), "min_due": money(200, 8000), "promo_amt": money(50, 2000, round_to=50),
        "loan_amt": money(50000, 2500000, round_to=10000), "fee": money(1, 600),
        "TRANSACTION_DATE": rng.choice(date_formats(d)),
        "TRANSACTION_DATE__2": rng.choice(date_formats(d - datetime.timedelta(days=rng.randrange(1, 10)))),
        "due_date": rng.choice(date_formats(dues)),
        "period_from": (d.replace(day=1)).strftime(rng.choice(["%d-%m-%Y", "%d/%m/%Y", "%d %b %Y"])),
        "period_to": d.strftime(rng.choice(["%d-%m-%Y", "%d/%m/%Y", "%d %b %Y"])),
        "month": d.strftime(rng.choice(["%B %Y", "%b %Y", "%b-%y", "%B"])),
        "time": fmt_time(rng),
        "CARD_IDENTIFIER": card, "CARD_IDENTIFIER__last4": last4,
        "CARD_IDENTIFIER__acct": acct, "CARD_IDENTIFIER__acct4": acct4, "CARD_IDENTIFIER__acct2": acct2,
        "TRANSACTION_REFERENCE": reference(rng),
        "MERCHANT": mname, "MERCHANT__vpa": mvpa, "vpa": mvpa, "mcat": mcat,
        "MERCHANT__person": pname, "MERCHANT__pvpa": pvpa, "pvpa": pvpa, "pname": pname,
        "MERCHANT__employer": rng.choice(["ACME TECHNOLOGIES PVT LTD", "INFOSYS LIMITED", "TATA CONSULTANCY SERVICES",
                                          "WIPRO LTD", "ZOHO CORPORATION", "FRESHWORKS TECHNOLOGIES", "ACCENTURE SOLUTIONS",
                                          "HCL TECHNOLOGIES", "RAHI SYSTEMS", "COGNIZANT TECHNOLOGY"]),
        "MERCHANT__fund": rng.choice(FUNDS) + rng.choice([" - Direct Growth", " Direct Plan Growth", " - Regular Plan", ""]),
        "MERCHANT__amc": rng.choice(["ICICI Prudential MF", "SBI Mutual Fund", "HDFC Mutual Fund", "Axis Mutual Fund",
                                     "Mirae Asset", "Parag Parikh MF", "Zerodha Coin", "Groww", "Kuvera"]),
        "stock": rng.choice(STOCKS), "qty": str(rng.randrange(1, 200)),
        "price": money(50, 4000), "units": f"{rng.uniform(0.5, 900):.3f}", "nav": f"{rng.uniform(10, 900):.4f}",
        "rate": f"{rng.choice([6.5, 6.8, 7.0, 7.1, 7.25, 7.5, 7.75, 8.0])}", "tenure": str(rng.choice([6, 12, 18, 24, 36, 60])),
        "pct": str(rng.choice([5, 10, 15, 20, 25, 50])), "points": str(rng.randrange(10, 5000)),
        "promo_target": rng.choice(PROMO_TARGETS),
        "upi_app": rng.choice(UPI_APPS),
        "PAYMENT_CHANNEL__app": rng.choice(UPI_APPS),
        "user": rng.choice([f"{user_first} {user_last}", user_first, f"{user_first.upper()} {user_last.upper()}", f"Mr. {user_first} {user_last}",
                            f"Ms. {user_first} {user_last}"]),
        "user_first": user_first,
        "terminal": rng.choice(["S1BW", "S1NC", "HDFC", "AXIS", "ICIC"]) + digits(rng, 6),
        "consumer_no": digits(rng, rng.choice([9, 10, 12])),
        "mobile_masked": f"XXXXXX{digits(rng, 4)}",
        "fx_cur": rng.choice(["USD", "EUR", "GBP", "SGD", "AED"]),
        "fx_amt": f"{rng.uniform(1, 400):.2f}",
        "order_items": str(rng.randrange(1, 8)),
        "otp_like": digits(rng, 6),
    }
    return ctx


# ---------------------------------------------------------------------------
# Templates
# ---------------------------------------------------------------------------
GREETINGS = [
    "Dear Customer,", "Dear Customer,", "Dear {user},", "Dear Cardmember,", "Dear Card Member,", "Hi {user_first},",
    "Hello {user},", "Dear Valued Customer,", "Dear Sir/Madam,", "Dear {BANK_NAME} Customer,", "Greetings from {BANK_NAME}!",
    "Dear Account Holder,",
]

FOOTERS = [
    "If you did not [make|authorise|authorize|initiate] this transaction, please [call|contact] us [immediately |]on {phone}.",
    "[Not you?|Didn't do this?|Not done by you?] Call {phone} [to block your card|immediately|24x7].",
    "[Please do not|Never] share your [card details, |]OTP[, PIN| or PIN|] or CVV with anyone. {BANK_NAME} never asks for these details.",
    "This is a [system-generated|system generated|computer generated] [e-mail|email|alert|message]. Please do not reply[ to this e-mail|].",
    "[For any queries|For assistance|In case of any query], [please |]call our 24x7 helpline {phone} or visit {site}.",
    "To report fraud, call {phone} or SMS BLOCK to the registered number.",
    "Stay safe! Beware of fraudulent calls asking for your account details.",
    "To stop receiving these alerts, update your preferences in NetBanking.",
    "Download the {app} app for instant updates on your account.",
    "The information contained in this e-mail is confidential and intended only for the named recipient. If you are not the intended recipient, please delete it.",
    "RBI never asks for your OTP or PIN. Do not respond to such calls.",
]
SIGNATURES = [
    "[Warm Regards|Regards|Sincerely|Thank you|Thanks & Regards],\n[Team |]{BANK_NAME__2}",
    "[Warm Regards|Regards],\n{BANK_NAME__2} [Customer Care|Team|Credit Cards]",
    "Thank you for banking with {BANK_NAME__2}.",
    "Always at your service,\n{BANK_NAME__2}",
    "- {BANK_NAME__2}",
]
# Receipts and fund-house mail come from the merchant / AMC, not the bank.
MERCHANT_GREETINGS = ["Hi {user_first},", "Hello {user_first},", "Dear {user},", "Dear Investor,", "Hey {user_first}!"]
MERCHANT_FOOTERS = [
    "Need help with your order? Visit the Help section in the app.",
    "This is an auto-generated email. Please do not reply.",
    "For any queries, write to us through the app or call our support team.",
    "You are receiving this email because you have an account with us.",
    "Rate your experience and help us serve you better.",
    "Mutual fund investments are subject to market risks. Read all scheme related documents carefully.",
    "Taxes are included where applicable. This is a computer generated invoice and does not require a signature.",
]
PROMO_TAILS = [
    "[Enjoy|Get] [up to |]{pct}% [cashback|discount|off] on {promo_target} [with|using] your card. [T&C apply.|Offer valid till {due_date}.]",
    "Get an instant personal loan of up to {cur}{loan_amt} in minutes. Apply on the {app} app.",
    "You have earned {points} reward points this month.",
    "Pay your bills on time with AutoPay and never miss a due date.",
]

# Each entry: (templates, type, category key).  category key: "m" = merchant's category,
# a category name, or None.  Bodies may span several sentences.
EXPENSE = [
    # UPI to a merchant
    (["{cur}{TRANSACTION_AMOUNT} has been debited from [account|A/c|a/c] {CARD_IDENTIFIER__acct} to VPA {vpa} {MERCHANT} on {TRANSACTION_DATE}. Your {PAYMENT_METHOD=UPI} transaction reference number is {TRANSACTION_REFERENCE}.",
      "Your [A/c|a/c|account] {CARD_IDENTIFIER__acct} is debited [by|for|with] {cur}{TRANSACTION_AMOUNT} on {TRANSACTION_DATE} [towards|for] {PAYMENT_METHOD=UPI} payment to {MERCHANT}[ ({vpa})|]. [UPI Ref|Ref No|RRN]: {TRANSACTION_REFERENCE}.",
      "{PAYMENT_METHOD=UPI} [txn|transaction|payment] of {cur}{TRANSACTION_AMOUNT} to {MERCHANT} [via {PAYMENT_CHANNEL__app} |]is successful. [Debited from|From] A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}. [Ref|UPI Ref No.] {TRANSACTION_REFERENCE}[. Avl Bal: {cur}{AVAILABLE_BALANCE}|].",
      "You have [paid|sent] {cur}{TRANSACTION_AMOUNT} to {MERCHANT__vpa} [using|via] {PAYMENT_METHOD=UPI} on {TRANSACTION_DATE}[ at {time}|]. [UPI Ref|Transaction ID]: {TRANSACTION_REFERENCE}.",
      "Money sent! {cur}{TRANSACTION_AMOUNT} paid to {MERCHANT} from your {BANK_NAME} account {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} via {PAYMENT_CHANNEL__app}. {PAYMENT_METHOD=UPI} Ref: {TRANSACTION_REFERENCE}",
      "Your a/c no. {CARD_IDENTIFIER__acct} is debited for {cur}{TRANSACTION_AMOUNT} on {TRANSACTION_DATE} and credited to a/c no. {CARD_IDENTIFIER__acct2} ({PAYMENT_METHOD=UPI} Ref no {TRANSACTION_REFERENCE}) - {MERCHANT}",
      "{BANK_NAME}: {cur}{TRANSACTION_AMOUNT} debited from A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}; {MERCHANT} credited. {PAYMENT_METHOD=UPI}:{TRANSACTION_REFERENCE}. Not you? Call {phone}."],
     "EXPENSE", "m"),
    # UPI / IMPS / NEFT to a person
    (["{cur}{TRANSACTION_AMOUNT} has been debited from [account|A/c] {CARD_IDENTIFIER__acct} to VPA {MERCHANT__pvpa} on {TRANSACTION_DATE}. Your {PAYMENT_METHOD=UPI} transaction reference number is {TRANSACTION_REFERENCE}.",
      "{cur}{TRANSACTION_AMOUNT} [is|has been] debited from your {BANK_NAME} [a/c|A/c|account] {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} towards {PAYMENT_METHOD=[IMPS|NEFT|RTGS]} to {MERCHANT__person} ([Ref No|UTR|Ref] {TRANSACTION_REFERENCE}).",
      "You have [sent|transferred] {cur}{TRANSACTION_AMOUNT} to {MERCHANT__person} [({pvpa}) |]via {PAYMENT_METHOD=UPI} on {TRANSACTION_DATE}. [Ref|UPI Ref No]: {TRANSACTION_REFERENCE}[. Available balance: {cur}{AVAILABLE_BALANCE}|]",
      "Fund transfer successful. Amount: {cur}{TRANSACTION_AMOUNT}\nBeneficiary: {MERCHANT__person}\nMode: {PAYMENT_METHOD=[IMPS|NEFT]}\nReference No: {TRANSACTION_REFERENCE}\nDate: {TRANSACTION_DATE}",
      "Dear Customer, {cur}{TRANSACTION_AMOUNT} transferred from A/c {CARD_IDENTIFIER__acct} to {MERCHANT__person} on {TRANSACTION_DATE} through {PAYMENT_METHOD=Net Banking}. Ref {TRANSACTION_REFERENCE}."],
     "EXPENSE", "Others"),
    # Credit card spend
    (["Your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} has been used for a transaction of {cur}{TRANSACTION_AMOUNT} on {TRANSACTION_DATE} at {time}. Info: {MERCHANT}. The Available Credit Limit on your card is {cur}{AVAILABLE_CREDIT_LIMIT} and Total Credit Limit is {cur}{TOTAL_CREDIT_LIMIT}.",
      "{cur}{TRANSACTION_AMOUNT} spent on your {BANK_NAME} {PAYMENT_METHOD=Credit Card} [no. |]{CARD_IDENTIFIER} at {MERCHANT} on {TRANSACTION_DATE} {time}. Avl Lmt: {cur}{AVAILABLE_CREDIT_LIMIT}[. Not you? SMS BLOCK {CARD_IDENTIFIER__last4} to {phone}|]",
      "Thank you for using your {BANK_NAME} {PAYMENT_METHOD=Credit Card} ending {CARD_IDENTIFIER__last4} for {cur}{TRANSACTION_AMOUNT} at {MERCHANT} on {TRANSACTION_DATE}. [Available limit|Avl limit]: {cur}{AVAILABLE_CREDIT_LIMIT}.",
      "Transaction Alert\nCard: {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER}\nAmount: {cur}{TRANSACTION_AMOUNT}\nMerchant: {MERCHANT}\nDate: {TRANSACTION_DATE}\nAvailable Credit Limit: {cur}{AVAILABLE_CREDIT_LIMIT}\nTotal Credit Limit: {cur}{TOTAL_CREDIT_LIMIT}",
      "A purchase of {cur}{TRANSACTION_AMOUNT} was made on your {BANK_NAME} card {CARD_IDENTIFIER} at {MERCHANT} ({PAYMENT_CHANNEL=[online|e-commerce|POS|contactless]}) on {TRANSACTION_DATE}. Avl bal: {cur}{AVAILABLE_CREDIT_LIMIT}",
      "You've spent {cur}{TRANSACTION_AMOUNT} at {MERCHANT} using your {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} on {TRANSACTION_DATE}. Your available credit limit is now {cur}{AVAILABLE_CREDIT_LIMIT}.",
      "Alert: {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} charged {cur}{TRANSACTION_AMOUNT} at {MERCHANT} on {TRANSACTION_DATE} at {time}."],
     "EXPENSE", "m"),
    # Debit card spend
    (["{cur}{TRANSACTION_AMOUNT} was spent on your {BANK_NAME} {PAYMENT_METHOD=Debit Card} {CARD_IDENTIFIER} at {MERCHANT} on {TRANSACTION_DATE} {time}. Available balance: {cur}{AVAILABLE_BALANCE}.",
      "Transaction alert: {cur}{TRANSACTION_AMOUNT} debited from A/c {CARD_IDENTIFIER__acct} using {PAYMENT_METHOD=Debit Card} {CARD_IDENTIFIER} at {MERCHANT} ({PAYMENT_CHANNEL=[POS|e-commerce|online]}) on {TRANSACTION_DATE}. Avl Bal {cur}{AVAILABLE_BALANCE}",
      "Your {PAYMENT_METHOD=Debit Card} ending {CARD_IDENTIFIER__last4} was used for {cur}{TRANSACTION_AMOUNT} at {MERCHANT} on {TRANSACTION_DATE}. Balance in A/c {CARD_IDENTIFIER__acct}: {cur}{AVAILABLE_BALANCE}.",
      "Account Number: {CARD_IDENTIFIER__acct}\nTransaction Type: Debit\nAmount: {cur}{TRANSACTION_AMOUNT}\nDate: {TRANSACTION_DATE}\nDescription: {PAYMENT_CHANNEL=POS} {MERCHANT}\nAvailable Balance: {cur}{AVAILABLE_BALANCE}"],
     "EXPENSE", "m"),
    # ATM
    (["{cur}{TRANSACTION_AMOUNT} withdrawn at {PAYMENT_CHANNEL=ATM} {terminal} from A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}. Avl Bal {cur}{AVAILABLE_BALANCE}.",
      "Cash withdrawal of {cur}{TRANSACTION_AMOUNT} from your account {CARD_IDENTIFIER__acct} using {PAYMENT_METHOD=Debit Card} {CARD_IDENTIFIER} at {BANK_NAME} {PAYMENT_CHANNEL=ATM} on {TRANSACTION_DATE} {time}. Available balance: {cur}{AVAILABLE_BALANCE}.",
      "{PAYMENT_CHANNEL=ATM} WDL: {cur}{TRANSACTION_AMOUNT} from A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}. Txn# {TRANSACTION_REFERENCE}. Bal {cur}{AVAILABLE_BALANCE}"],
     "EXPENSE", "Others"),
    # Utility / telecom / biller payments (EXPENSE, Needs)
    (["@utility@Payment [successful|received]! {cur}{TRANSACTION_AMOUNT} paid towards {MERCHANT} bill for consumer no {consumer_no} on {TRANSACTION_DATE}. Transaction ID {TRANSACTION_REFERENCE}.",
      "@biller@Your bill payment of {cur}{TRANSACTION_AMOUNT} to {MERCHANT} using {BANK_NAME} {PAYMENT_METHOD=[Net Banking|Debit Card|UPI]} is successful. Ref No: {TRANSACTION_REFERENCE}, Date: {TRANSACTION_DATE}.",
      "@biller@Thank you! We have received {cur}{TRANSACTION_AMOUNT} towards your {MERCHANT} [account|connection|number] {mobile_masked} on {TRANSACTION_DATE}. Receipt no: {TRANSACTION_REFERENCE}.",
      "@telecom@Recharge of {cur}{TRANSACTION_AMOUNT} for {MERCHANT} mobile {mobile_masked} is successful. [Debited from your account {CARD_IDENTIFIER__acct}.|Paid via {PAYMENT_METHOD=UPI}.] Txn ID {TRANSACTION_REFERENCE}"],
     "EXPENSE", "bill"),
    # Mandate / auto-debit / EMI
    (["@mandate@{cur}{TRANSACTION_AMOUNT} has been debited from your A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} towards {PAYMENT_METHOD=[NACH|ECS]} mandate for {MERCHANT}. Avl Bal: {cur}{AVAILABLE_BALANCE}",
      "@mandate@Your {PAYMENT_CHANNEL=[e-mandate|AutoPay|standing instruction]} payment of {cur}{TRANSACTION_AMOUNT} to {MERCHANT} was successful on {TRANSACTION_DATE}. [Card|Account]: {CARD_IDENTIFIER}.",
      "EMI of {cur}{TRANSACTION_AMOUNT} for your loan account {CARD_IDENTIFIER__acct2} has been debited from A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}. Thank you.",
      "@mandate@{cur}{TRANSACTION_AMOUNT} debited via {PAYMENT_CHANNEL=AutoPay} to {MERCHANT} from your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} on {TRANSACTION_DATE}."],
     "EXPENSE", "m"),
    # International
    (["Your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} has been used for a transaction of {fx_cur} {fx_amt} ({cur}{TRANSACTION_AMOUNT}) on {TRANSACTION_DATE} at {MERCHANT}. Avl Limit: {cur}{AVAILABLE_CREDIT_LIMIT}",
      "International transaction alert: {fx_cur} {fx_amt} (equivalent {cur}{TRANSACTION_AMOUNT}) spent at {MERCHANT} on card {CARD_IDENTIFIER} on {TRANSACTION_DATE}. Forex markup applies."],
     "EXPENSE", "m"),
    # Bank charges
    (["{cur}{TRANSACTION_AMOUNT} has been debited from your A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} towards [annual fee|SMS alert charges|debit card annual maintenance charges|cheque book charges] (incl. GST).",
      "Annual fee of {cur}{TRANSACTION_AMOUNT} has been charged to your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} on {TRANSACTION_DATE}."],
     "EXPENSE", "Others"),
    # Bank alert for money sent to an investment platform
    (["{cur}{TRANSACTION_AMOUNT} debited from A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} to {MERCHANT__inv} via {PAYMENT_METHOD=[UPI|NEFT|NACH]}. Ref {TRANSACTION_REFERENCE}.",
      "Your SIP debit of {cur}{TRANSACTION_AMOUNT} towards {MERCHANT__inv} has been processed from your account {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}."],
     "EXPENSE", "Investments"),
]

INCOME = [
    (["Dear Customer, {cur}{TRANSACTION_AMOUNT} has been credited to your A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} by {PAYMENT_METHOD=NEFT} from {MERCHANT__employer}. Avl Bal: {cur}{AVAILABLE_BALANCE}",
      "Salary credit: {cur}{TRANSACTION_AMOUNT__salary} credited to your {BANK_NAME} account {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} [from|by] {MERCHANT__employer}.",
      "{cur}{TRANSACTION_AMOUNT} credited to A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} from VPA {MERCHANT__pvpa} ({PAYMENT_METHOD=UPI} Ref No {TRANSACTION_REFERENCE}).",
      "You have received {cur}{TRANSACTION_AMOUNT} from {MERCHANT__person} [via {PAYMENT_CHANNEL__app}|through {PAYMENT_METHOD=UPI}|by {PAYMENT_METHOD=IMPS}] on {TRANSACTION_DATE}. [It has been credited to|Credited to] your account {CARD_IDENTIFIER__acct}.",
      "Interest of {cur}{TRANSACTION_AMOUNT} has been credited to your [Savings Account|savings a/c|FD account] {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}[. Available balance: {cur}{AVAILABLE_BALANCE}|].",
      "Cashback of {cur}{TRANSACTION_AMOUNT} has been credited to your {BANK_NAME} [card|account] {CARD_IDENTIFIER} on {TRANSACTION_DATE}.",
      "Dividend of {cur}{TRANSACTION_AMOUNT} from {MERCHANT__amc} credited to your account {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}.",
      "Account Number: {CARD_IDENTIFIER__acct}\nTransaction Type: Credit\nAmount: {cur}{TRANSACTION_AMOUNT}\nDate: {TRANSACTION_DATE}\nDescription: {PAYMENT_METHOD=[NEFT|IMPS|UPI]}-{MERCHANT__person}\nAvailable Balance: {cur}{AVAILABLE_BALANCE}",
      "{cur}{TRANSACTION_AMOUNT} received in your {BANK_NAME} account {CARD_IDENTIFIER__acct} from {MERCHANT__person} on {TRANSACTION_DATE}. Ref: {TRANSACTION_REFERENCE}"],
     "INCOME", None),
]

REFUND = [
    (["Dear Customer, a refund of {cur}{TRANSACTION_AMOUNT} from {MERCHANT} has been credited to your {BANK_NAME} {PAYMENT_METHOD=[Credit Card|Debit Card]} {CARD_IDENTIFIER} on {TRANSACTION_DATE}.",
      "We have [initiated|processed] a refund of {cur}{TRANSACTION_AMOUNT} for your order {TRANSACTION_REFERENCE}. It will be credited to your original payment method in [5-7|3-5|7-10] business days.",
      "Refund of {cur}{TRANSACTION_AMOUNT} received from {MERCHANT} in your A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE}. Ref {TRANSACTION_REFERENCE}.",
      "Your refund of {cur}{TRANSACTION_AMOUNT} for the cancelled order from {MERCHANT} has been processed on {TRANSACTION_DATE}.",
      "{cur}{TRANSACTION_AMOUNT} credited to your card {CARD_IDENTIFIER} on {TRANSACTION_DATE} as a refund from {MERCHANT}. Available credit limit: {cur}{AVAILABLE_CREDIT_LIMIT}."],
     "REFUND", "m?"),
]

REVERSAL = [
    (["{cur}{TRANSACTION_AMOUNT} debited on {TRANSACTION_DATE__2} for {PAYMENT_METHOD=UPI} Ref {TRANSACTION_REFERENCE} has been [credited back|reversed] to your A/c {CARD_IDENTIFIER__acct} as the transaction was [unsuccessful|declined by the beneficiary bank].",
      "Reversal of {cur}{TRANSACTION_AMOUNT} has been credited to your account {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} against the failed transaction [ref|Ref No] {TRANSACTION_REFERENCE}.",
      "Your dispute for {cur}{TRANSACTION_AMOUNT} at {MERCHANT} has been resolved in your favour. The amount has been credited to your card {CARD_IDENTIFIER} on {TRANSACTION_DATE}.",
      "Chargeback of {cur}{TRANSACTION_AMOUNT} credited to your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} on {TRANSACTION_DATE}.",
      "The amount of {cur}{TRANSACTION_AMOUNT} wrongly debited from your account {CARD_IDENTIFIER__acct} has been reversed on {TRANSACTION_DATE}."],
     "REVERSAL", None),
]

FAILED = [
    (["Your {PAYMENT_METHOD=UPI} transaction of {cur}{TRANSACTION_AMOUNT} to {MERCHANT} [has failed|failed|could not be completed] on {TRANSACTION_DATE}. [Any amount debited will be reversed within [3|5] working days.|No money has been debited.|] Ref no {TRANSACTION_REFERENCE}.",
      "Your {BANK_NAME} {PAYMENT_METHOD=[Debit Card|Credit Card]} {CARD_IDENTIFIER} transaction of {cur}{TRANSACTION_AMOUNT} at {MERCHANT} was declined [on {TRANSACTION_DATE} |]due to [insufficient balance|incorrect PIN|exceeding the daily limit|the card being blocked|an invalid CVV].",
      "Transaction declined: {cur}{TRANSACTION_AMOUNT} at {MERCHANT} on card {CARD_IDENTIFIER} on {TRANSACTION_DATE}. Reason: [Insufficient funds|Incorrect PIN|Limit exceeded|Online usage disabled].",
      "Payment of {cur}{TRANSACTION_AMOUNT} to {MERCHANT__person} via {PAYMENT_METHOD=[IMPS|UPI|NEFT]} was unsuccessful on {TRANSACTION_DATE}. Please try again.",
      "Your payment of {cur}{TRANSACTION_AMOUNT} to {MERCHANT} could not be processed. [If money was debited, it will be refunded automatically.|Please retry after some time.]"],
     "FAILED_TRANSACTION", "m?"),
]

PENDING = [
    (["@mandate@{cur}{TRANSACTION_AMOUNT} will be debited from your [A/c|account] {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} towards {PAYMENT_CHANNEL=[e-mandate|standing instruction|AutoPay]} for {MERCHANT}. Please maintain sufficient balance.",
      "@subs@Your {MERCHANT} subscription of {cur}{TRANSACTION_AMOUNT} will be debited from your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} on {TRANSACTION_DATE} as per the {PAYMENT_CHANNEL=e-mandate} registered by you.",
      "Your EMI of {cur}{TRANSACTION_AMOUNT} for loan a/c {CARD_IDENTIFIER__acct2} is due on {due_date}. It will be auto-debited from A/c {CARD_IDENTIFIER__acct}.",
      "Your payment of {cur}{TRANSACTION_AMOUNT} to {MERCHANT} is [pending|under process|being processed]. We will notify you once it is complete. Ref {TRANSACTION_REFERENCE}.",
      "{PAYMENT_METHOD=[NEFT|RTGS|IMPS]} transfer of {cur}{TRANSACTION_AMOUNT} to {MERCHANT__person} has been initiated on {TRANSACTION_DATE} and is awaiting confirmation from the beneficiary bank.",
      "@mandate@Upcoming debit: {cur}{TRANSACTION_AMOUNT} to {MERCHANT} on {TRANSACTION_DATE} via {PAYMENT_CHANNEL=AutoPay}. To cancel, visit the {app} app."],
     "PENDING_TRANSACTION", "m?"),
]

INVESTMENT = [
    (["Dear Investor, your SIP [purchase|installment] of {cur}{TRANSACTION_AMOUNT} in {MERCHANT__fund} has been processed on {TRANSACTION_DATE}. Units allotted: {units} at NAV {nav}.",
      "Your order to buy {qty} shares of {stock} at {cur}{price} has been executed on {TRANSACTION_DATE}. Total value: {cur}{TRANSACTION_AMOUNT}. Order No: {TRANSACTION_REFERENCE}.",
      "Thank you for investing {cur}{TRANSACTION_AMOUNT} in {MERCHANT__fund} through {MERCHANT__amc}. Your units will be allotted at the applicable NAV. Folio: {CARD_IDENTIFIER__acct}.",
      "Your Fixed Deposit of {cur}{TRANSACTION_AMOUNT} has been booked on {TRANSACTION_DATE} for {tenure} months at {rate}% p.a. FD No: {CARD_IDENTIFIER__acct2}.",
      "Digital gold purchase of {cur}{TRANSACTION_AMOUNT} successful on {TRANSACTION_DATE}. Gold credited: {units} g. Transaction ID {TRANSACTION_REFERENCE}.",
      "Purchase confirmation: {MERCHANT__fund}\nAmount: {cur}{TRANSACTION_AMOUNT}\nNAV: {nav}\nUnits: {units}\nDate: {TRANSACTION_DATE}"],
     "INVESTMENT", "Investments"),
]

BILL_PAYMENT = [
    (["{cur}{TRANSACTION_AMOUNT} has been debited from your A/c {CARD_IDENTIFIER__acct} on {TRANSACTION_DATE} towards your {BANK_NAME} {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER}.",
      "Thank you for your payment of {cur}{TRANSACTION_AMOUNT} towards your {BANK_NAME} [Credit Card|Card] ending {CARD_IDENTIFIER__last4}, received on {TRANSACTION_DATE}. Your available credit limit is now {cur}{AVAILABLE_CREDIT_LIMIT}.",
      "We have received your payment of {cur}{TRANSACTION_AMOUNT} for your {PAYMENT_METHOD=Credit Card} {CARD_IDENTIFIER} on {TRANSACTION_DATE}. It will reflect in your card account within [24|48] hours.",
      "Payment of {cur}{TRANSACTION_AMOUNT} received towards your card {CARD_IDENTIFIER} on {TRANSACTION_DATE}. Thank you for paying your credit card bill on time.",
      "Credit card bill payment of {cur}{TRANSACTION_AMOUNT} to {BANK_NAME} card {CARD_IDENTIFIER} is successful via {PAYMENT_CHANNEL__app}. Ref {TRANSACTION_REFERENCE}."],
     "BILL_PAYMENT", None),
]

STATEMENT = [
    (["Your {BANK_NAME} {PAYMENT_METHOD=Credit Card} statement for {month} is ready. Total Amount Due: {cur}{due}. Minimum Amount Due: {cur}{min_due}. Payment Due Date: {due_date}.",
      "Your [credit card|card] statement for card {CARD_IDENTIFIER} has been generated.\nStatement Date: {period_to}\nTotal Amount Due: {cur}{due}\nMinimum Amount Due: {cur}{min_due}\nDue Date: {due_date}\nCredit Limit: {cur}{TOTAL_CREDIT_LIMIT}\nAvailable Credit Limit: {cur}{AVAILABLE_CREDIT_LIMIT}",
      "Your e-statement for [Savings Account|account|A/c] {CARD_IDENTIFIER__acct} for the period {period_from} to {period_to} is attached. [Closing balance: {cur}{AVAILABLE_BALANCE}.|]",
      "Payment reminder: [your|the] {BANK_NAME} [Credit Card|card] {CARD_IDENTIFIER} payment of {cur}{due} is due on {due_date}. Please pay at least the minimum amount due of {cur}{min_due} to avoid late fees.",
      "Your account summary for {month}: Opening balance {cur}{big_amount}, total credits {cur}{due}, total debits {cur}{min_due}, closing balance {cur}{AVAILABLE_BALANCE}.",
      "Your monthly statement is now available in the {app} app. Total outstanding: {cur}{due}. Unbilled amount: {cur}{min_due}.",
      "Your {BANK_NAME} credit card statement is attached. To open it, enter the first four letters of your name followed by your date of birth."],
     "STATEMENT", None),
]

NON_FINANCIAL = [
    (["Get {pct}% cashback up to {cur}{promo_amt} on your next {promo_target} order using your {BANK_NAME} card. Offer valid till {due_date}. T&C apply.",
      "Congratulations! You have a pre-approved personal loan of {cur}{loan_amt} at {rate}% p.a. Get funds in your account in 10 seconds. Apply now on the {app} app.",
      "You have successfully logged in to {app} on {period_to} at {time}. If this wasn't you, call {phone} immediately.",
      "Your {BANK_NAME} debit card has been dispatched and will reach you in 5-7 working days.",
      "Please update your KYC to continue enjoying uninterrupted banking services. Visit your nearest {BANK_NAME} branch or update online.",
      "Your registered mobile number has been updated successfully. If you did not request this change, contact {phone}.",
      "{MERCHANT__person} has requested {cur}{promo_amt} from you on {PAYMENT_CHANNEL__app}. Approve the request only if you know the sender. Never enter your PIN to receive money.",
      "{cur}{TRANSACTION_AMOUNT} transferred from your A/c {CARD_IDENTIFIER__acct} to your own A/c {CARD_IDENTIFIER__acct2} on {TRANSACTION_DATE}. [This is a self transfer between your accounts.|Self transfer.]",
      "Introducing the new {BANK_NAME} Millennia Credit Card with 5% cashback on online shopping. Apply now and get a joining bonus.",
      "Your reward points balance is {points}. Redeem them for vouchers and air miles before they expire.",
      "Stay alert! Fraudsters may call pretending to be bank officials. {BANK_NAME} will never ask for your card number, CVV or PIN.",
      "Here are this week's top stories on personal finance: how to plan your taxes, the best fixed deposit rates and more. Read now.",
      "Your credit score has been updated. Check your latest score on the {app} app for free.",
      "Your cheque book request has been received and will be dispatched to your registered address.",
      "Shop for {cur}{promo_amt} or more on {promo_target} and get an instant discount of {pct}% with {BANK_NAME} cards. Limited period offer.",
      "Your new device has been registered for {app}. You can now use mobile banking on this device.",
      "Fixed deposit rates revised: now earn up to {rate}% p.a. on deposits for {tenure} months. Book an FD today."],
     "NON_FINANCIAL", None),
]

MERCHANT_RECEIPT = [
    (["@food@Thank you for ordering with {MERCHANT}! Your order #{TRANSACTION_REFERENCE} has been delivered.\nItem total {cur}{due}\nDelivery fee {cur}{fee}\nGrand Total {cur}{TRANSACTION_AMOUNT}\nPaid via {PAYMENT_METHOD=[UPI|Credit Card|Debit Card]}",
      "@shop@Your {MERCHANT} order has been placed. Order ID: {TRANSACTION_REFERENCE}. Amount paid: {cur}{TRANSACTION_AMOUNT}. [Payment method|Paid using]: {PAYMENT_METHOD=[UPI|Credit Card|Net Banking|Debit Card]}.",
      "@ride@Thanks for riding with {MERCHANT}, {user_first}. Here's your receipt for the trip on {TRANSACTION_DATE}.\nTotal {cur}{TRANSACTION_AMOUNT}\nPayment: {PAYMENT_CHANNEL=[Paytm Wallet|Cash|UPI]}",
      "@shop@Invoice from {MERCHANT}\nInvoice No: {TRANSACTION_REFERENCE}\nDate: {TRANSACTION_DATE}\nItems: {order_items}\nAmount: {cur}{TRANSACTION_AMOUNT}\nThank you for shopping with us!",
      "@subs@Your {MERCHANT} membership has been renewed. {cur}{TRANSACTION_AMOUNT} was charged to your card ending {CARD_IDENTIFIER__last4} on {TRANSACTION_DATE}.",
      "@travel@Booking confirmed! {MERCHANT} booking ID {TRANSACTION_REFERENCE}. Total paid: {cur}{TRANSACTION_AMOUNT}."],
     "MERCHANT_RECEIPT", "m"),
]

# Target mix. EXPENSE is the main case; the rest teach what NOT to draft.
FAMILIES = [
    (EXPENSE, 34), (INCOME, 9), (REFUND, 5), (REVERSAL, 4), (FAILED, 7), (PENDING, 6),
    (INVESTMENT, 6), (BILL_PAYMENT, 6), (STATEMENT, 8), (NON_FINANCIAL, 10), (MERCHANT_RECEIPT, 5),
]
# Within EXPENSE: how often each sub-family is used.
EXPENSE_WEIGHTS = [26, 12, 22, 12, 5, 8, 6, 3, 2, 4]


def choose_category(key, ctx, rng):
    if key is None:
        return None
    if key == "m":
        return ctx["mcat"]
    if key == "m?":  # optional: sometimes left empty, as labellers may
        return ctx["mcat"] if rng.random() < 0.7 else None
    if key == "bill":
        return "Needs"
    return key


def _pool(category, *first_names):
    wanted = set(first_names)
    return [(names, vpa, category) for names, vpa in MERCHANTS[category] if not wanted or names[0] in wanted]


TELECOM = _pool("Needs", "AIRTEL", "JIO", "VI", "ACT FIBERNET", "TATA PLAY")
UTILITY = _pool("Needs", "BESCOM", "TSSPDCL", "MSEDCL", "TATA POWER", "ADANI ELECTRICITY", "INDANE GAS", "BWSSB")
INSURANCE = _pool("Needs", "LIC OF INDIA", "STAR HEALTH INSURANCE")
SUBS = _pool("Wants", "NETFLIX", "SPOTIFY", "PRIME VIDEO", "JIOHOTSTAR", "YOUTUBE PREMIUM", "APPLE SERVICES", "CULTFIT")
TRAVEL = _pool("Wants", "MAKEMYTRIP", "GOIBIBO", "INDIGO", "AIR INDIA", "BOOKMYSHOW", "PVR INOX", "OYO ROOMS", "AIRBNB")
SHOP = [m for m in _pool("Wants") if m not in SUBS and m not in TRAVEL] + _pool(
    "Needs", "BIGBASKET", "BLINKIT", "ZEPTO", "SWIGGY INSTAMART", "PHARMEASY", "TATA 1MG", "NETMEDS")
POOLS = {
    "telecom": TELECOM, "utility": UTILITY, "biller": TELECOM + UTILITY + INSURANCE,
    "mandate": TELECOM + UTILITY + INSURANCE + SUBS, "subs": SUBS, "travel": TRAVEL, "shop": SHOP,
    "food": _pool("Food"), "ride": _pool("Needs", "UBER", "OLA", "RAPIDO", "NAMMA YATRI"),
}
POOL_RE = re.compile(r"@(\w+)@")


def generate_one(rng):
    families, weights = zip(*FAMILIES)
    family = rng.choices(families, weights=weights)[0]
    sub = rng.choices(family, weights=EXPENSE_WEIGHTS)[0] if family is EXPENSE else family[0]
    templates, txn_type, cat_key = sub
    ctx = make_ctx(rng)

    inv_names, _ = rng.choice(MERCHANTS["Investments"])
    ctx["MERCHANT__inv"] = rng.choice(inv_names)

    body = rng.choice(templates)
    m = POOL_RE.match(body)
    if m:  # this template needs a particular kind of merchant
        body = body[m.end():]
        names, vpa, cat = rng.choice(POOLS[m.group(1)])
        ctx["MERCHANT"], ctx["mcat"] = rng.choice(names), cat
        if vpa:
            ctx["vpa"] = ctx["MERCHANT__vpa"] = vpa
    if "{MERCHANT__p" in body:  # paid a person
        ctx["mcat"] = "Others"
    if "EMI of" in body:  # loan EMIs are Needs
        ctx["mcat"] = "Needs"

    # Merchant receipts and fund-house confirmations are not bank mail (FDs are).
    from_merchant = txn_type == "MERCHANT_RECEIPT" or (txn_type == "INVESTMENT" and "Fixed Deposit" not in body)
    greetings, footers = (MERCHANT_GREETINGS, MERCHANT_FOOTERS) if from_merchant else (GREETINGS, FOOTERS)
    parts = []
    if rng.random() < 0.75:
        parts.append(rng.choice(greetings))
    parts.append(body)
    if not from_merchant and txn_type != "NON_FINANCIAL" and rng.random() < 0.12:
        parts.append(rng.choice(PROMO_TAILS))
    parts.extend(rng.sample(footers, rng.choices([0, 1, 2, 3], weights=[25, 35, 28, 12])[0]))
    if not from_merchant and rng.random() < 0.55:
        parts.append(rng.choice(SIGNATURES))
    joiner = rng.choices(["\n", "\n\n", " "], weights=[45, 35, 20])[0]
    template = joiner.join(parts)

    text, spans = render(template, ctx, rng)
    if rng.random() < 0.06:  # SMS-style shouting; spans keep their offsets
        text = text.upper()
    category = choose_category(cat_key, ctx, rng)
    domain = ctx["domain"]
    if from_merchant:
        name = ctx["MERCHANT__amc"] if txn_type == "INVESTMENT" else ctx["MERCHANT"]
        domain = (re.sub(r"[^a-z0-9]", "", name.lower().split()[0]) or "merchant") + rng.choice([".com", ".in", ".co.in"])
    return text, spans, txn_type, category, domain


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=10000)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--out", default="data/synth_emails.jsonl")
    args = ap.parse_args(argv)

    rng = random.Random(args.seed)
    rows, seen, problems = [], set(), 0
    attempts = 0
    while len(rows) < args.n and attempts < args.n * 3:
        attempts += 1
        text, spans, txn_type, category, domain = generate_one(rng)
        if normalize_text(text) != text:
            text_n = normalize_text(text)
            if len(text_n) != len(text):
                problems += 1
                continue
            text = text_n
        ex = data_lib.make_example(text, spans, txn_type, category, ENTITY_TYPES, "email",
                                   sender_domain=domain, synthetic=True)
        if ex["id"] in seen:
            continue
        errs = data_lib.validate_example(ex)
        if errs:
            problems += 1
            if problems <= 5:
                print("refused:", errs[:2], repr(text[:120]), file=sys.stderr)
            continue
        seen.add(ex["id"])
        rows.append(ex)

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    data_lib.write_jsonl(args.out, rows)
    types = collections.Counter(r["type"] for r in rows)
    ents = collections.Counter(s["label"] for r in rows for s in r["spans"])
    print(f"wrote {len(rows)} synthetic emails to {args.out} ({problems} refused)")
    print("types:", dict(sorted(types.items(), key=lambda kv: -kv[1])))
    print("entity spans:", dict(sorted(ents.items(), key=lambda kv: -kv[1])))
    missing = set(TYPE_LABELS) - set(types)
    if missing:
        sys.exit(f"no examples for types: {sorted(missing)}")


if __name__ == "__main__":
    main()
