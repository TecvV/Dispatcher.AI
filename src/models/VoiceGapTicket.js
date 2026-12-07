import mongoose from "mongoose";

const voiceGapTicketSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", default: null, index: true },
    question: { type: String, required: true },
    answer: { type: String, default: "" },
    status: { type: String, enum: ["open", "resolved"], default: "open", index: true },
    callbackRequested: { type: Boolean, default: false },
    callbackCallId: { type: mongoose.Schema.Types.ObjectId, ref: "VoiceRelayCall", default: null },
    metadata: { type: Object, default: {} },
    resolvedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export const VoiceGapTicket = mongoose.model("VoiceGapTicket", voiceGapTicketSchema);
