# Labelling guide: bank, card and UPI alert emails

This guide covers the emails used to train the transaction encoder. Read it before labelling and
keep it open while you work. Consistent labels matter more than fast labels.

## 0. Whose emails may be labelled

Only two kinds of email may be labelled:

* the developer's own exported emails, and
* emails donated directly by people who agreed to it in writing.

**Never** label emails of app users, meaning Gmail data the product reads through the Gmail API.
Google's policy forbids using that data to train a shared model, so it never enters `ml/` in any
form. Keep a simple consent log of who donated, when, and for what purpose.

## 1. Scrubbing (before anything is imported into Label Studio)

Scrub every email before it goes into Label Studio. `prepare_emails.py` and `preannotate.py`
refuse text that still contains any of these:

* a run of 9 or more digits
* an email address
* a card number written in groups, such as `4111 1111 1111 1111`
* a mobile number written in groups, such as `+91 98765 43210`

Those checks are only a safety net. They cannot find names, so a human must review every email.

| What | Rule | Example |
|---|---|---|
| Account and card numbers | Keep only the last 4 digits, masked as `XX1234`. | `50100123455572` becomes `XX5572` |
| Already-masked numbers | Keep them as they are. They count as `XX1234`-style masks. | `XXXXXXXX5572`, `xx1234`, `**** 1234` |
| Other runs of 9+ digits (UPI ref, RRN, UTR, phone, customer ID, Aadhaar) | Mask every digit except the last 4 with `X`. `textutil.mask_long_digit_runs()` does this and keeps the text the same length. | `UPI Ref 612345678901` becomes `UPI Ref XXXXXXXX8901` |
| Personal names (account holder, people paid or paying) | Replace with a fake Indian name of similar length. Use the same fake name for the same person within an email. Never keep a real name. | `Rahul Sharma` becomes `Amit Verma` |
| Personal UPI VPAs | Replace the name part with a fake name. Phone-number VPAs are covered by the digit rule. | `rahul.s@okaxis` becomes `amit.v@okaxis` |
| Merchant VPAs and merchant names | **Keep.** They are the signal the model learns from. | `swiggy@icici`, `AMAZON PAY INDIA` |
| Email addresses | Replace with `[email]`. | `alerts@hdfcbank.net` becomes `[email]` |
| Postal addresses, PAN, date of birth, customer IDs | Remove, or replace with a placeholder. | |
| Links | Drop query strings and tracking tokens. Keep the domain only if it is useful. | |
| Amounts, dates, bank names, card or channel words | **Keep unchanged.** | |

Two more rules:

* Convert HTML to text with the **same converter the server uses**. That keeps the training text
  and the text seen in production alike.
* Training code applies `textutil.normalize_text()`, which maps NBSP and other Unicode spaces to a
  plain space. You do not need to do it by hand.

`train.py` replaces `X` runs inside `TRANSACTION_REFERENCE` spans with random digits during
training. This helps the model recognise real, unmasked references in production.

## 2. Label Studio setup

1. Install Label Studio in its own venv: `pip install label-studio`, then run `label-studio start`.
2. Create a project. Under **Labeling Interface → Code**, paste the configuration below.
3. Import `data/ls_tasks.json`. `preannotate.py` creates this file, with or without GLiNER
   suggestions. Each task needs `text` and `sender_domain`.
4. When you finish, go to **Export → JSON** (not JSON-MIN) and save the file under `data/exports/`.
   Then run `python prepare_emails.py --input data/exports/<file>.json`.

```xml
<View>
  <Header value="Sender: $sender_domain"/>
  <Header value="Label EVERY occurrence of EVERY entity type. Money spans = digits only (no Rs/INR/₹, no '/-')."/>
  <Labels name="entities" toName="text" showInline="true">
    <Label value="TRANSACTION_AMOUNT" background="#e6194b" hotkey="1"/>
    <Label value="AVAILABLE_BALANCE" background="#3cb44b" hotkey="2"/>
    <Label value="AVAILABLE_CREDIT_LIMIT" background="#4363d8" hotkey="3"/>
    <Label value="TOTAL_CREDIT_LIMIT" background="#911eb4" hotkey="4"/>
    <Label value="MERCHANT" background="#f58231" hotkey="5"/>
    <Label value="TRANSACTION_DATE" background="#42d4f4" hotkey="6"/>
    <Label value="PAYMENT_METHOD" background="#f032e6" hotkey="7"/>
    <Label value="PAYMENT_CHANNEL" background="#9bbf2e" hotkey="8"/>
    <Label value="BANK_NAME" background="#469990" hotkey="9"/>
    <Label value="CARD_IDENTIFIER" background="#9a6324" hotkey="0"/>
    <Label value="TRANSACTION_REFERENCE" background="#808000" hotkey="q"/>
  </Labels>
  <Text name="text" value="$text" granularity="symbol"/>
  <Header value="Transaction type (exactly one)"/>
  <Choices name="txn_type" toName="text" choice="single" required="true" showInline="true">
    <Choice value="EXPENSE"/>
    <Choice value="INCOME"/>
    <Choice value="REFUND"/>
    <Choice value="REVERSAL"/>
    <Choice value="FAILED_TRANSACTION"/>
    <Choice value="PENDING_TRANSACTION"/>
    <Choice value="INVESTMENT"/>
    <Choice value="BILL_PAYMENT"/>
    <Choice value="STATEMENT"/>
    <Choice value="NON_FINANCIAL"/>
    <Choice value="MERCHANT_RECEIPT"/>
  </Choices>
  <Header value="Category: required for EXPENSE / MERCHANT_RECEIPT / INVESTMENT; optional for PENDING / REFUND / REVERSAL / FAILED; leave EMPTY for INCOME / BILL_PAYMENT / STATEMENT / NON_FINANCIAL"/>
  <Choices name="category" toName="text" choice="single" showInline="true">
    <Choice value="Needs"/>
    <Choice value="Wants"/>
    <Choice value="Food"/>
    <Choice value="Investments"/>
    <Choice value="Others"/>
  </Choices>
</View>
```

`prepare_emails.py` depends on the control names `entities`, `txn_type` and `category`, and on the
label values. Do not rename them.

## 3. Entity spans

General rules:

* **Label every occurrence**, everywhere in the email: subject line, body and footer. An unlabelled
  amount teaches the model that the amount is "O". This is the most common mistake.
* **Tight boundaries.** Select exactly the characters, with no surrounding spaces or punctuation.
  Never cut a word or number in half; the export check rejects that.
* Spans never overlap. Each character belongs to at most one span.

### 3.1 Money: amount, balance and the two limits

Money spans contain **only the number**. Include the digits, grouping commas and decimals.
Exclude the currency marker (`Rs.`, `INR`, `₹`), the trailing `/-`, and `Cr` or `Dr` suffixes.

| Type | What it is | Typical cues |
|---|---|---|
| `TRANSACTION_AMOUNT` | Money moved by **this** transaction: debited, credited, spent, refunded, reversed, failed or to be debited. | "debited for Rs **2,999.00**", "**₹349** spent", "EMI of Rs.**23,360**" |
| `AVAILABLE_BALANCE` | Balance of a **bank account** (savings, current or prepaid) after or around the transaction. | "Avl Bal", "Available balance", "Clear Bal", "Closing balance" |
| `AVAILABLE_CREDIT_LIMIT` | Credit still available on a **credit card**. | "Avl Lmt", "Available limit", "Available credit limit"; also "Avl Bal" **on a credit-card alert** |
| `TOTAL_CREDIT_LIMIT` | Total sanctioned limit of the credit card. | "Credit limit", "Total credit limit", "Card limit" |

Decision rules:

1. Ask first: is the number the money that moved now? If yes, it is `TRANSACTION_AMOUNT`, whatever
   other words surround it.
2. Some credit-card alerts say "Avl bal". There it means available **credit limit**, so label it
   `AVAILABLE_CREDIT_LIMIT`. On debit, prepaid and bank-account alerts, label it `AVAILABLE_BALANCE`.
3. If both the INR amount actually debited and a foreign-currency amount appear, label **only the
   INR amount** (for example "USD 12.99 (INR **1,105.32**)"). If only the foreign amount appears,
   label it. The same value repeated (subject and body) is labelled at every occurrence.
4. Fees and taxes: when a total debited figure is shown, label only the total. When only the
   components are shown ("Rs 500 + GST Rs 90"), label only the main amount (500).
5. Do **not** label these with any money type: total amount due, minimum amount due, outstanding,
   unbilled amount, cash limit, reward points, cashback *offers*, or amounts in promotions.
6. Statements: label the `TOTAL_CREDIT_LIMIT` and `AVAILABLE_CREDIT_LIMIT` figures if present.
   The amounts due stay unlabelled (rule 5).

Worked examples (spans in **bold**):

* "Rs.**500.00** spent on HDFC Bank Card XX1234 at AMAZON on 08-Dec-26. Avl Lmt: Rs **45,320.10**"
  is `TRANSACTION_AMOUNT` 500.00 and `AVAILABLE_CREDIT_LIMIT` 45,320.10.
* "A/c XX5572 debited by Rs **2,000**; Avl Bal Rs **10,500.25**" is `TRANSACTION_AMOUNT` 2,000 and
  `AVAILABLE_BALANCE` 10,500.25.
* "Credit Limit: Rs **2,00,000** | Available Credit Limit: Rs **1,45,320.10** | Total Due: Rs
  54,679.90" is `TOTAL_CREDIT_LIMIT` 2,00,000 and `AVAILABLE_CREDIT_LIMIT` 1,45,320.10. Total Due
  stays unlabelled.

### 3.2 Other entities

* **`MERCHANT`**: the counterparty as written. That is the payee for debits and the payer for
  credits and refunds, for example "SWIGGY", "Amazon Pay India" or "BookMyShow". If there is no
  name, label the merchant VPA (`swiggy@icici`). For a person (P2P), label the (scrubbed, fake)
  name or VPA.
* **`TRANSACTION_DATE`**: the transaction date as written, such as `08-Dec-26`, `08/12/2026` or
  `2026-12-08`. Leave a time out unless it is glued to the date with no space
  (`2026-12-08:14:35:10`). Do not label due dates, statement periods or email header dates.
* **`PAYMENT_METHOD`**: the instrument or payment rail: `UPI`, `IMPS`, `NEFT`, `RTGS`,
  `Credit Card`, `Debit Card`, `Net Banking`, `NACH`/`ECS`, `cheque`, `wallet`.
* **`PAYMENT_CHANNEL`**: where or how the payment was initiated: `POS`, `ATM`, `e-commerce` or
  `online`, `contactless`, an app (`Google Pay`, `PhonePe`, `BHIM`, `Paytm`), `branch`,
  `AutoPay`/`e-mandate`/`standing instruction`.
  * Example: "UPI txn via PhonePe" is `PAYMENT_METHOD` UPI plus `PAYMENT_CHANNEL` PhonePe.
  * Example: "POS txn on Debit Card" is `PAYMENT_CHANNEL` POS plus `PAYMENT_METHOD` Debit Card.
* **`BANK_NAME`**: the bank or issuer name, such as "HDFC Bank", "SBI", "ICICI Bank" or "Axis
  Bank". Label it every time it appears, signatures included. Do not label it inside URLs, domains
  or email addresses.
* **`CARD_IDENTIFIER`**: the masked card **or account** identifier of the user's instrument,
  including the mask: `XX1234`, `XXXXXXXX5572`. For "card ending 4321", label `4321`.
* **`TRANSACTION_REFERENCE`**: the ID only, without the "Ref No:" prefix. This covers UPI ref,
  RRN, IMPS/NEFT reference, UTR, transaction ID and order ID.

## 4. Transaction type (exactly one)

| Type | Use when | Notes |
|---|---|---|
| `EXPENSE` | Money **left** the user's account or card: purchase, P2P payment, bill or recharge, loan EMI debit, mandate or auto-debit (NACH, e-mandate, SI), ATM withdrawal, money sent to an investment platform from the bank. | EMI and mandate debits are `EXPENSE` once the money has left the account. |
| `INCOME` | Money **received**: salary, P2P received, interest, cashback credited, dividends. | No category. |
| `REFUND` | A merchant returned money for a purchase (cancelled order, return). | Category optional (that of the original purchase). |
| `REVERSAL` | The bank reversed a debit: a failed UPI was debited then reversed, a dispute or chargeback was credited, a wrong debit was corrected. | Different from `REFUND`: the merchant did not decide it. |
| `FAILED_TRANSACTION` | The transaction failed or was declined and no money moved (yet). | Example: "declined due to insufficient balance". If the money is later reversed, that email is `REVERSAL`. |
| `PENDING_TRANSACTION` | A future or not-yet-final debit: "will be debited on", a mandate scheduled, an EMI due notice for an auto-debit, a payment initiated or under process. | An advance notice is never `EXPENSE`. |
| `INVESTMENT` | A confirmation **from an investment platform, AMC, RTA or broker**: SIP processed, units allotted, order executed, FD booked. | A bank alert for money sent to Zerodha is `EXPENSE` with category `Investments`. |
| `BILL_PAYMENT` | A **credit-card bill payment**, from either side. The bank says "Rs 15,000 debited towards HDFC Credit Card XX1234"; the issuer says "Payment of Rs 15,000 received towards your card". | No category, because it settles purchases already counted. Utility bills are `EXPENSE` with `Needs`. |
| `STATEMENT` | Statements and e-statements, statement or due-date reminders for a card or account, account summaries. | No category. |
| `NON_FINANCIAL` | Nothing to record: OTPs, login or security alerts, promotions, KYC, newsletters, UPI collect or payment *requests*, and **explicit self-transfers** between the user's own accounts ("to self", "between your accounts"). | Self-transfers the text does not mark as such are labelled by what the text says (`EXPENSE` or `INCOME`). |
| `MERCHANT_RECEIPT` | An order confirmation, invoice or receipt **from the merchant**, such as a Swiggy order, Uber trip or Amazon invoice. | Category required. |

Tie-breakers:

* When one email mixes several kinds of content, label its primary purpose. A transaction alert
  with a promotion attached is still the transaction type.
* "Payment successful" from a biller or BBPS for electricity, mobile or DTH is `EXPENSE` with
  `Needs`.
* A refund email that says "will be credited in 5-7 days" is `REFUND`. The refund is decided even
  if it has not been credited yet.

## 5. Category

The category records the purpose of spending. It is required for `EXPENSE`, `MERCHANT_RECEIPT`
and `INVESTMENT`. It is optional for `PENDING_TRANSACTION`, `REFUND`, `REVERSAL` and
`FAILED_TRANSACTION`. Leave it empty for `INCOME`, `BILL_PAYMENT`, `STATEMENT` and
`NON_FINANCIAL`.

| Category | Includes | Indian examples |
|---|---|---|
| `Food` | Restaurants, food delivery, cafés | Swiggy (food), Zomato, EatSure, Domino's, McDonald's, KFC, Starbucks, Chaayos, Haldiram's |
| `Needs` | Groceries, utilities, telecom, rent, insurance, healthcare, fuel, local commute, EMIs, education | BigBasket, Blinkit, Zepto, Swiggy Instamart, DMart, JioMart; BESCOM, Tata Power, MSEDCL, Indane; Jio, Airtel, Vi, ACT, Tata Play; LIC; Apollo Pharmacy, PharmEasy, Netmeds, Tata 1mg; IOCL, HPCL, BPCL; Uber, Ola, Rapido, Namma Yatri, metro; school or college fees; loan EMIs |
| `Wants` | Shopping, entertainment, subscriptions, travel and holidays, personal care | Amazon (default), Flipkart, Myntra, Ajio, Nykaa, Meesho; BookMyShow, PVR INOX, Netflix, Prime Video, JioHotstar, Spotify; MakeMyTrip, Goibibo, IndiGo, Air India, hotels, Airbnb, long-distance IRCTC trips; salons |
| `Investments` | Mutual funds, SIPs, stocks, NPS, PPF, FD or RD, gold | Zerodha, Groww, Upstox, Angel One, Kuvera, Paytm Money, CAMS, KFintech, NPS, digital gold, SGB |
| `Others` | P2P transfers to people, ATM cash, gifts and donations, wallet top-ups, bank charges, unknown merchant | Payments to a person's VPA, ATM withdrawal, Paytm wallet load |

Decide by what the email shows. For example, an Amazon Fresh order is `Needs` and a Swiggy
Instamart order is `Needs`, while a Swiggy food order is `Food`. If you cannot tell, use the
merchant's main business.

## 6. Quality

* Double-label about 10% of tasks with two people and resolve any disagreement here, by updating
  this guide.
* Before every training run, read `data/emails_report.json`. Fix the refused tasks in Label
  Studio; do not edit the JSONL by hand.
