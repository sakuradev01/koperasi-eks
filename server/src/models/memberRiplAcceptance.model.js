import mongoose, { Schema } from "mongoose";

const memberRiplAcceptanceSchema = new Schema({
  memberUuid: { type: String, required: true, trim: true, index: true },
  memberId: { type: Schema.Types.ObjectId, ref: "Member", default: null },
  versionKey: { type: String, required: true, trim: true },
  versionLabel: { type: String, default: "", trim: true },
  title: { type: String, default: "", trim: true },
  acceptedText: { type: String, required: true },
  contentHash: { type: String, required: true, index: true },
  signatureImage: { type: String, default: "" },
  source: { type: String, enum: ["registration", "reacceptance", "historical_import"], default: "reacceptance" },
  acceptedAt: { type: Date, default: null },
}, { timestamps: true });

memberRiplAcceptanceSchema.index({ memberUuid: 1, versionKey: 1 }, { unique: true });
memberRiplAcceptanceSchema.index({ memberUuid: 1, acceptedAt: -1 });

export const MemberRiplAcceptance = mongoose.model("MemberRiplAcceptance", memberRiplAcceptanceSchema);
