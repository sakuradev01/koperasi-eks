import express from "express";
import {
  getAlumniMembershipStatuses,
  requirePanelApiKey,
} from "../controllers/integration/alumniMembershipStatus.controller.js";

const router = express.Router();

router.post(
  "/panel/alumni-membership-status",
  requirePanelApiKey,
  getAlumniMembershipStatuses,
);

export default router;
