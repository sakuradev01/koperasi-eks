import mongoose, { Schema } from "mongoose";

const memberRiplRequirementSchema = new Schema({
  memberUuid: { type: String, required: true, trim: true },
  requiredVersionKey: { type: String, required: true, trim: true },
  requiredVersionLabel: { type: String, default: "", trim: true },
  status: { type: String, enum: ["pending", "completed", "cancelled"], default: "pending", index: true },
  requestedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  requestedAt: { type: Date, default: Date.now },
  cancelledBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  cancelledAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  acceptanceId: { type: Schema.Types.ObjectId, ref: "MemberRiplAcceptance", default: null },
  versionHistory: [{
    fromVersionKey: { type: String, required: true },
    toVersionKey: { type: String, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    changedAt: { type: Date, default: Date.now },
    fromRequestedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    fromRequestedAt: { type: Date, default: null },
    reason: { type: String, default: "active_version_changed" },
  }],
}, { timestamps: true });

memberRiplRequirementSchema.index(
  { memberUuid: 1 },
  { unique: true, partialFilterExpression: { status: "pending" } },
);
memberRiplRequirementSchema.index({ memberUuid: 1, requestedAt: -1 });

export const MemberRiplRequirement = mongoose.model("MemberRiplRequirement", memberRiplRequirementSchema);
