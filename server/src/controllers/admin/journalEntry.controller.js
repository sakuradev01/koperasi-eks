import {
  createJournalEntry,
  deleteJournalEntry,
  getJournalEntry,
  JournalEntryError,
  updateJournalEntry,
} from "../../services/journalEntry.service.js";

function respondError(res, error) {
  const status = error instanceof JournalEntryError
    ? error.statusCode
    : (error?.name === "CastError" ? 400 : 500);
  res.status(status).json({ success: false, message: error.message || "Journal entry request failed." });
}

export const getJournalEntryDetail = async (req, res) => {
  try {
    const data = await getJournalEntry(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: "Journal entry not found." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    respondError(res, error);
  }
};

export const createJournalEntryRecord = async (req, res) => {
  try {
    const data = await createJournalEntry(req.body || {});
    res.status(201).json({ success: true, data });
  } catch (error) {
    respondError(res, error);
  }
};

export const updateJournalEntryRecord = async (req, res) => {
  try {
    const data = await updateJournalEntry(req.params.id, req.body || {});
    if (!data) return res.status(404).json({ success: false, message: "Journal entry not found." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    respondError(res, error);
  }
};

export const deleteJournalEntryRecord = async (req, res) => {
  try {
    const data = await deleteJournalEntry(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: "Journal entry not found." });
    res.status(200).json({ success: true, message: "Journal entry deleted." });
  } catch (error) {
    respondError(res, error);
  }
};
