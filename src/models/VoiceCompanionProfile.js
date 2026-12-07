import mongoose from "mongoose";

const voiceCompanionProfileSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    role: { type: String, default: "supportive_companion", index: true },
    summary: { type: String, default: "" },
    emotionalState: { type: String, default: "neutral" },
    confidence: { type: String, default: "low" },
    supportNeeds: { type: [String], default: [] },
    keyMemory: { type: [String], default: [] },
    lastHistoryHash: { type: String, default: "" },
    lastCallAt: { type: Date, default: null }
  },
  { timestamps: true }
);

voiceCompanionProfileSchema.index({ userId: 1, role: 1 }, { unique: true });

export const VoiceCompanionProfile = mongoose.model("VoiceCompanionProfile", voiceCompanionProfileSchema);
