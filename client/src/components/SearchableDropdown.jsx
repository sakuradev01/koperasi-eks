/* eslint-disable react/prop-types */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Searchable select with optional group headers and disabled hierarchy rows
 * (master / submenu separators). Same UX as accounting Transactions.
 *
 * Flat options: { value, label, sublabel?, disabled?, indent?, type?: "header" }
 * Grouped: { label, items: [{ value, label, sublabel? }] } + grouped={true}
 */
export default function SearchableDropdown({
  value,
  onChange,
  options = [],
  placeholder = "Select...",
  grouped = false,
  disabled = false,
  className = "",
  ariaLabel,
  searchPlaceholder = "Cari...",
  portal = false,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [menuPosition, setMenuPosition] = useState(null);
  const containerRef = useRef(null);
  const buttonRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const menuRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      const clickedTrigger = containerRef.current?.contains(e.target);
      const clickedMenu = menuRef.current?.contains(e.target);
      if (!clickedTrigger && !clickedMenu) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const flatOptions = useMemo(() => {
    if (!grouped) return options;
    const flat = [];
    options.forEach((group) => {
      flat.push({ type: "header", label: group.label });
      (group.items || []).forEach((item) => flat.push(item));
    });
    return flat;
  }, [options, grouped]);

  const filteredOptions = useMemo(() => {
    if (!search) return flatOptions;
    const q = search.trim().toLowerCase();
    if (!q) return flatOptions;
    if (grouped) {
      return options.flatMap((group) => {
        const matches = (group.items || []).filter((opt) => (
          (opt.label || "").toLowerCase().includes(q)
          || (opt.sublabel || "").toLowerCase().includes(q)
        ));
        return matches.length ? [{ type: "header", label: group.label }, ...matches] : [];
      });
    }
    return flatOptions.filter((opt) => {
      if (opt.type === "header") return true;
      if (opt.disabled) {
        // keep master/submenu separators when searching (visual grouping)
        return true;
      }
      return (
        (opt.label || "").toLowerCase().includes(q) ||
        (opt.sublabel || "").toLowerCase().includes(q)
      );
    });
  }, [flatOptions, grouped, options, search]);

  const selectableOptions = filteredOptions.filter(
    (o) => o.type !== "header" && !o.disabled
  );

  const selectedLabel = useMemo(() => {
    const found = flatOptions.find(
      (o) => o.type !== "header" && !o.disabled && o.value === value
    );
    return found ? found.label : "";
  }, [flatOptions, value]);

  const handleKeyDown = (e) => {
    if (!isOpen) {
      if (e.key === "ArrowDown" || e.key === "Enter") {
        setIsOpen(true);
        e.preventDefault();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(i + 1, selectableOptions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (highlightIdx >= 0 && selectableOptions[highlightIdx]) {
        onChange(selectableOptions[highlightIdx].value);
        setIsOpen(false);
        setSearch("");
      }
    } else if (e.key === "Escape") {
      setIsOpen(false);
      setSearch("");
    }
  };

  useEffect(() => {
    if (isOpen && listRef.current && highlightIdx >= 0) {
      const items = listRef.current.querySelectorAll("[data-selectable]");
      if (items[highlightIdx]) {
        items[highlightIdx].scrollIntoView({ block: "nearest" });
      }
    }
  }, [highlightIdx, isOpen]);

  useEffect(() => {
    if (!isOpen || !portal) {
      setMenuPosition(null);
      return undefined;
    }

    const updatePosition = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;

      const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - 8);
      const spaceAbove = Math.max(0, rect.top - 8);
      const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      const availableSpace = openAbove ? spaceAbove : spaceBelow;
      const maxHeight = Math.min(288, availableSpace);

      setMenuPosition({
        position: "fixed",
        top: openAbove ? rect.top - maxHeight - 4 : rect.bottom + 4,
        left: rect.left,
        width: rect.width,
        maxHeight,
        zIndex: 10050,
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    document.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      document.removeEventListener("scroll", updatePosition, true);
    };
  }, [isOpen, portal]);

  const menu = isOpen ? (
    <div
      ref={menuRef}
      style={portal ? menuPosition || undefined : undefined}
      className={`${portal ? "fixed" : "absolute left-0 top-full mt-1"} ${portal && !menuPosition ? "invisible" : ""} z-[10050] flex max-h-72 w-full flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl`}
    >
      <div className="shrink-0 border-b border-gray-100 p-2">
        <input
          ref={inputRef}
          type="text"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setHighlightIdx(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          className="w-full rounded border border-gray-200 px-2.5 py-1.5 text-sm outline-none focus:border-blue-400"
        />
      </div>
      <div ref={listRef} role="listbox" className="min-h-0 flex-1 overflow-y-auto">
        {filteredOptions.length === 0 && (
          <div role="status" className="px-3 py-4 text-center text-sm text-gray-400">
            Tidak ada hasil
          </div>
        )}
        {filteredOptions.map((opt, idx) => {
          if (opt.type === "header") {
            return (
              <div
                key={`h-${idx}`}
                role="presentation"
                className="border-t border-gray-100 bg-gray-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gray-400"
              >
                {opt.label}
              </div>
            );
          }
          if (opt.disabled) {
            return (
              <div
                key={`d-${idx}`}
                role="presentation"
                className={`cursor-default select-none px-3 py-1.5 text-sm ${
                  opt.indent === 1
                    ? "border-t border-blue-100/50 bg-blue-50/60 pl-5 font-semibold text-blue-700"
                    : "bg-gray-100 font-bold text-gray-800"
                }`}
              >
                {opt.label}
              </div>
            );
          }
          const selectIdx = selectableOptions.indexOf(opt);
          const isHighlighted = selectIdx === highlightIdx;
          const isSelected = opt.value === value;
          return (
            <div
              key={opt.value || `o-${idx}`}
              role="option"
              aria-selected={isSelected}
              data-selectable
              onClick={() => {
                onChange(opt.value);
                setIsOpen(false);
                setSearch("");
              }}
              className={`cursor-pointer px-3 py-2 text-sm transition ${
                opt.indent === 2 ? "pl-9" : opt.indent === 1 ? "pl-5" : ""
              } ${isHighlighted ? "bg-blue-50" : ""} ${
                isSelected ? "bg-blue-50/50 font-semibold text-blue-700" : "text-gray-700"
              } hover:bg-blue-50`}
            >
              {opt.label}
              {opt.sublabel && <span className="ml-1 text-xs text-gray-400">{opt.sublabel}</span>}
            </div>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          if (!disabled) {
            setIsOpen(!isOpen);
            setHighlightIdx(-1);
            setTimeout(() => inputRef.current?.focus(), 50);
          }
        }}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        className={`w-full flex items-center justify-between border border-gray-300 rounded-md px-3 py-2.5 text-sm text-left transition
          ${disabled ? "bg-gray-100 cursor-not-allowed" : "bg-white hover:border-blue-400 cursor-pointer"}
          ${isOpen ? "ring-2 ring-blue-500 border-blue-500" : ""}`}
      >
        <span className={selectedLabel ? "text-gray-900 truncate" : "text-gray-400"}>
          {selectedLabel || placeholder}
        </span>
        <svg
          className={`w-4 h-4 text-gray-400 shrink-0 ml-2 transition ${isOpen ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {portal && menu && typeof document !== "undefined" ? createPortal(menu, document.body) : menu}
    </div>
  );
}
