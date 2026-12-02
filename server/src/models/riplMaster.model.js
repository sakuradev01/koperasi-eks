import mongoose, { Schema } from "mongoose";

const riplMasterSchema = new Schema({
  versionKey: { type: String, required: true, unique: true, trim: true },
  displayLabel: { type: String, required: true, trim: true },
  title: { type: String, required: true, trim: true },
  content: { type: String, required: true },
  contentHash: { type: String, required: true, index: true },
  status: { type: String, enum: ["draft", "active", "archived"], default: "draft" },
  imported: { type: Boolean, default: false },
  historicalImportManifestHash: { type: String, default: "", trim: true },
  historicalFrom: { type: Date, default: null },
  historicalTo: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  activatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  activatedAt: { type: Date, default: null },
}, { timestamps: true });

riplMasterSchema.index({ status:  1 }, { unique: true, partialFilterExpression: { status: "active" } });

export const RiplMaster = mongoose.model("RiplMaster", riplMasterSchema);
