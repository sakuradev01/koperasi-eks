import express from "express";
import { verifyToken } from "../middlewares/auth.middleware.js";
import { requireFeaturePermission } from "../middlewares/permission.middleware.js";
import {
  activateRiplDraft,
  cancelRiplForMember,
  createRiplDraft,
  deleteRiplDraft,
  getActiveRiplAdmin,
  getMemberRiplHistory,
  getRiplVersionAcceptances,
  listRiplVersions,
  requestRiplForMember,
  requestRiplForMembersBulk,
  updateRiplDraft,
} from "../controllers/admin/riplMaster.controller.js";

const router = express.Router();
router.get("/ripl-master/active", verifyToken, requireFeaturePermission("riplMaster", "view"), getActiveRiplAdmin);
router.get("/ripl-master", verifyToken, requireFeaturePermission("riplMaster", "view"), listRiplVersions);
router.get("/ripl-master/:versionKey/acceptances", verifyToken, requireFeaturePermission("riplMaster", "view"), getRiplVersionAcceptances);
router.post("/ripl-master", verifyToken, requireFeaturePermission("riplMaster", "create"), createRiplDraft);
router.put("/ripl-master/:versionKey", verifyToken, requireFeaturePermission("riplMaster", "edit"), updateRiplDraft);
router.delete("/ripl-master/:versionKey", verifyToken, requireFeaturePermission("riplMaster", "delete"), deleteRiplDraft);
router.post("/ripl-master/:versionKey/activate", verifyToken, requireFeaturePermission("riplMaster", "edit"), activateRiplDraft);
router.get("/ripl-master/members/:uuid/history", verifyToken, requireFeaturePermission("riplMaster", "view"), getMemberRiplHistory);
router.post("/ripl-master/members/requirements/bulk", verifyToken, requireFeaturePermission("riplMaster", "edit"), requestRiplForMembersBulk);
router.post("/ripl-master/members/:uuid/requirement", verifyToken, requireFeaturePermission("riplMaster", "edit"), requestRiplForMember);
router.post("/ripl-master/members/:uuid/requirement/cancel", verifyToken, requireFeaturePermission("riplMaster", "edit"), cancelRiplForMember);

export default router;
