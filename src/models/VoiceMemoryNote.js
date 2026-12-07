import mongoose from "mongoose";

const voiceMemoryNoteSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", default: null, index: true },
    title: { type: String, default: "" },
    content: { type: String, required: true },
    sourceType: {
      type: String,
      enum: ["manual_note", "gap_resolution", "call_fact", "telegram_command", "voice_training"],
      default: "manual_note"
    },
    tags: { type: [String], default: [] },
    language: { type: String, default: "hinglish" },
    metadata: { type: Object, default: {} }
  },
  { timestamps: true }
);

export const VoiceMemoryNote = mongoose.model("VoiceMemoryNote", voiceMemoryNoteSchema);
