const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const userSchema = mongoose.Schema({
  name: {
    type: String,
    required: true
  }, email: {
    type: String,
    required: true,
    unique: true
  }, password: {
    type: String,
    required: true
  }, pic: {
    type: String,
    default: "https://www.pngfind.com/pngs/m/676-6764065_default-profile-picture-transparent-hd-png-download.png"
  }, verified: {
    type: Boolean,
    required: true,
    default: false
  },
  subscriptions: {
    type: {
      web: {
        type: mongoose.Schema.Types.Mixed,
        default: {}
      },
      mobile: {
        type: mongoose.Schema.Types.Mixed, 
        default: {}
      }
    },
    required: true, 
    default: { web: {}, mobile: {} }
  }
}, { timestamps: true })

const User = mongoose.model("User", userSchema);

const noteModel = mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    category: {
      type: String,
      required: false,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },
    pinned: {
      type: Boolean,
      default: false
    },
    archived: {
      type: Boolean,
      default: false
    },
    color: {
      type: String,
      default: "#202124",
    },
    // Free-form labels (several per note), trimmed, de-duplicated, case kept as typed.
    labels: {
      type: [String],
      default: [],
    },
    // The AI agent that wrote the current text, or null when the user did (routes/notes.js).
    lastAgent: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

const Note = mongoose.model("Note", noteModel)


const noteHistoryModel = mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "Note"
    },
    h1: {
      type: String,
    },
    h2: {
      type: String,
    },
    h3: {
      type: String,
    }
  }, {
  timestamps: true,
}
);

const NoteHistory = mongoose.model("NoteHistory", noteHistoryModel);


const noteAccessModel = mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "Note"
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },
    isActive: {
      type: Boolean,
      require: true
    }
  }, {
  timestamps: true,
}
)

const NoteAccess = mongoose.model("NoteAccess", noteAccessModel);


const expensesModel = mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: "User",
  },
  cost: {
    type: Number,
    require: true
  },
  category: {
    type: String,
    require: true
  },
  description: {
    type: String,
    require: true
  },
  date: {
    type: Date,
    require: true
  },
  isActive: {
    type: Boolean,
    require: true,
    default: true
  },
  // Where the expense came from. Gmail drafts the user accepted carry the Gmail
  // message id in sourceRef, so the same email can never become two expenses.
  source: {
    type: String,
    enum: ["manual", "gmail", "telegram", "receipt", "sms"],
    default: "manual",
  },
  sourceRef: {
    // No default on purpose: the unique index below only covers string values,
    // and a default null on manual expenses would make them collide.
    type: String,
    select: false,
  },

}, {
  timestamps: true,
})

expensesModel.index({ user: 1, date: -1 });
expensesModel.index(
  { user: 1, sourceRef: 1 },
  { unique: true, partialFilterExpression: { sourceRef: { $type: "string" } } }
);

const Expenses = mongoose.model("Expenses", expensesModel);

// ─── Gmail → expense drafts ────────────────────────────────────────────────
// Kept in their own collections, never on User: /api/users/info returns the
// user document to the browser and `protect` caches it in Redis.

const EXPENSE_CATEGORIES = ["Needs", "Wants", "Food", "Investments", "Others"];

const encryptedSecret = new mongoose.Schema({
  kv: { type: Number, required: true },
  iv: { type: String, required: true },
  tag: { type: String, required: true },
  ct: { type: String, required: true },
}, { _id: false });

const gmailConnectionModel = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  // One Google mailbox can be linked to one noteit account only.
  mailbox: { type: String, required: true, lowercase: true, trim: true, unique: true },
  refreshToken: { type: encryptedSecret, required: true, select: false },
  status: { type: String, enum: ["active", "revoked", "error"], default: "active" },
  // Rotated on every link/delink; sync writes are conditional on it, so a sync
  // still running when the user delinks can't write anything back.
  generation: { type: String, required: true },
  connectedAt: { type: Date, required: true },
  lastSyncAt: { type: Date, default: null },
  lastErrorCode: { type: String, default: null },
  failures: { type: Number, default: 0 },
  ignoredSenders: { type: [String], default: [] },
}, { timestamps: true, collection: "gmail_connections" });

const GmailConnection = mongoose.model("GmailConnection", gmailConnectionModel);

const expenseDraftModel = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  sourceRef: { type: String, required: true, select: false },
  generation: { type: String, required: true, select: false },
  cost: { type: Number, required: true },
  currency: { type: String, default: "INR" },
  category: { type: String, enum: EXPENSE_CATEGORIES, required: true },
  description: { type: String, default: "" },
  merchant: { type: String, default: "" },
  date: { type: Date, required: true },
  transactionType: { type: String },
  paymentMethod: { type: String, default: "" },
  paymentChannel: { type: String, default: "" },
  bankName: { type: String, default: "" },
  cardId: { type: String, default: null },
  senderDomain: { type: String, default: "" },
  extractionConfidence: { type: Number },
  categoryConfidence: { type: Number },
  needsReview: { type: Boolean, default: true },
  modelVersion: { type: String, select: false },
  embedding: { type: [Number], select: false },
  // Unreviewed financial data doesn't pile up: drafts vanish after 30 days.
  expiresAt: { type: Date, required: true },
}, { timestamps: true, collection: "expense_drafts" });

expenseDraftModel.index({ user: 1, sourceRef: 1 }, { unique: true });
expenseDraftModel.index({ user: 1, date: -1 });
expenseDraftModel.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ExpenseDraft = mongoose.model("ExpenseDraft", expenseDraftModel);

// Dedupe ledger: every Gmail message the sync has looked at, so a declined or
// skipped email is never processed again. Stores no content.
const gmailSeenMessageModel = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  sourceRef: { type: String, required: true },
  outcome: { type: String, enum: ["skipped", "drafted", "accepted", "declined", "failed"], required: true },
  attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
}, { timestamps: true, collection: "gmail_seen_messages" });

gmailSeenMessageModel.index({ user: 1, sourceRef: 1 }, { unique: true });
gmailSeenMessageModel.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const GmailSeenMessage = mongoose.model("GmailSeenMessage", gmailSeenMessageModel);

// Per-user personalisation: merchant embedding → the category this user chose.
const expenseCorrectionModel = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  modelVersion: { type: String, required: true },
  embedding: { type: [Number], required: true },
  category: { type: String, enum: EXPENSE_CATEGORIES, required: true },
  merchant: { type: String, default: "" },
}, { timestamps: true, collection: "expense_corrections" });

expenseCorrectionModel.index({ user: 1, modelVersion: 1, createdAt: -1 });

const ExpenseCorrection = mongoose.model("ExpenseCorrection", expenseCorrectionModel);

// ─── Monthly budgets ───────────────────────────────────────────────────────
// One document per user. `limits` maps category → monthly amount. `alerted`
// records alerts already sent, as "YYYY-MM|<category>|warning|critical", so
// each threshold notifies at most once per month.
const expenseBudgetModel = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  limits: { type: Map, of: Number, default: {} },
  alerted: { type: [String], default: [] },
}, { timestamps: true });

const ExpenseBudget = mongoose.model("ExpenseBudget", expenseBudgetModel);

// ─── Telegram link ─────────────────────────────────────────────────────────
// Which Telegram chat belongs to which user (quick capture, reminders, alerts).
// chatId kept as a string: Telegram ids can exceed 32 bits.
const telegramLinkModel = mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  chatId: { type: String, required: true, unique: true },
  username: { type: String, default: "" },
  linkedAt: { type: Date, default: Date.now },
}, { timestamps: true });

const TelegramLink = mongoose.model("TelegramLink", telegramLinkModel);


const REMINDER_REPEATS = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"];

// A reminder tied to a place instead of a time ("when I get to the office"). The app checks the
// phone's position while it is open and calls POST /api/remainders/:id/arrive when it is within
// `radius` metres; `every` keeps the reminder after it rings so it rings on every arrival.
const reminderLocationModel = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  lat: { type: Number, required: true, min: -90, max: 90 },
  lng: { type: Number, required: true, min: -180, max: 180 },
  radius: { type: Number, required: true, min: 50, max: 5000 },
  every: { type: Boolean, default: false },
}, { _id: false });

const remainderModel = mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: "User",
  },
  date: {
    // When it rings. A location reminder has no time: it rings on arrival instead.
    type: Date,
    required: function () { return !this.location; },
    default: null,
  }, location: {
    type: reminderLocationModel,
    default: null,
  }, description: {
    type:String,
  }, note: {
    // Optional: the note this reminder is about ("Remind me" on a note).
    type: mongoose.Schema.Types.ObjectId,
    ref: "Note",
    default: null,
  }, firedAt: {
    // When the notification went out; unset for reminders dismissed before firing.
    type: Date,
    default: null,
  }, expired: {
    // true once fired or marked done — the existing name, kept for the MCP tools.
    type: Boolean,
    required: true,
    default: false
  }, latestNotification: {
    type: Object
  }, repeat: {
    // How the reminder recurs. When a repeating reminder fires (or is marked done),
    // it moves to its next occurrence instead of staying expired.
    type: String,
    enum: REMINDER_REPEATS,
    default: "none",
  }
}, { timestamps: true })

remainderModel.index({ user: 1, expired: 1, date: 1 });

const Remainder = mongoose.model("Remainder", remainderModel)

const portfolioModel = mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: "User",
  },
  symbol: {
    type: String,
    required: true,
  }, quantity: { 
    type: Number,
    required : true
  }, price: { 
    type: Number,
    required: true
  },
  purchaseDate: { 
    type: Date,
    required: true,
  }, comments: { 
    type: String,
    required : false
  }
}, { timestamps: true })

const Portfolio = mongoose.model("Portfolio", portfolioModel);
  const tradeBookModel = mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    ref: "User",
  },
  symbol: { type: String, required: true },
  isin: { type: String },
  trade_date: { type: Date, required: true },
  exchange: { type: String },
  segment: { type: String },
  series: { type: String },
  trade_type: { type: String, required: true },
  auction: { type: Boolean },
  quantity: { type: Number, required: true },
  price: { type: Number, required: true },
  trade_id: { type: String, required: true },
  order_id: { type: String, required: true },
  order_execution_time: { type: Date }
}, { timestamps: true });

tradeBookModel.index({ user: 1, trade_id: 1, order_id: 1 }, { unique: true });

const TradeBook = mongoose.model("TradeBook", tradeBookModel);

module.exports = {
  User, Note, NoteHistory, NoteAccess, Expenses, Remainder, Portfolio, TradeBook,
  GmailConnection, ExpenseDraft, GmailSeenMessage, ExpenseCorrection, EXPENSE_CATEGORIES,
  ExpenseBudget, TelegramLink, REMINDER_REPEATS,
}