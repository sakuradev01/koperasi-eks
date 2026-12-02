import express from "express";
import { requireFeaturePermission } from "../middlewares/permission.middleware.js";
import {
  createJournalEntryRecord,
  deleteJournalEntryRecord,
  getJournalEntryDetail,
  updateJournalEntryRecord,
} from "../controllers/admin/journalEntry.controller.js";

const router = express.Router();

router.get("/:id", requireFeaturePermission("akuntansi", "view"), getJournalEntryDetail);
router.post("/", requireFeaturePermission("akuntansi", "create"), createJournalEntryRecord);
router.put("/:id", requireFeaturePermission("akuntansi", "edit"), updateJournalEntryRecord);
router.delete("/:id", requireFeaturePermission("akuntansi", "delete"), deleteJournalEntryRecord);

export default router;
