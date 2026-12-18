/**
 * Client-Side CIS Kit PDF Parser, Cross-Page Validator, Auto-Filler. & Exporter
 * Runs 100% in the browser using PDF.js + pdf-lib (zero server required).
 */

(function (global) {
  "use strict";

  function norm(text) {
    if (!text) return "";
    return String(text)
      .replace(/\u2019|\u2018/g, "'")
      .replace(/\u201c|\u201d/g, '"')
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function parseDate(val) {
    const v = norm(val);
    if (!v) return null;
    const m = v.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/);
    if (m) {
      const d = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10) - 1;
      let y = parseInt(m[3], 10);
      if (y < 100) y += y > 50 ? 1900 : 2000;
      const dt = new Date(y, mo, d);
      if (dt.getFullYear() === y && dt.getMonth() === mo && dt.getDate() === d) return dt;
    }
    const months = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };
    const m2 = v.match(/^(\d{1,2})[-\/]([A-Za-z]{3})[-\/](\d{2,4})$/);
    if (m2) {
      const d = parseInt(m2[1], 10);
      const mo = months[m2[2].toLowerCase()];
      let y = parseInt(m2[3], 10);
      if (y < 100) y += y > 50 ? 1900 : 2000;
      if (mo !== undefined) return new Date(y, mo, d);
    }
    return null;
  }

  function similar(a, b) {
    const s1 = norm(a).toUpperCase();
    const s2 = norm(b).toUpperCase();
    if (!s1 || !s2) return 0;
    if (s1 === s2) return 1;
    const len1 = s1.length, len2 = s2.length;
    const dp = Array.from({ length: len1 + 1 }, () => new Array(len2 + 1).fill(0));
    for (let i = 0; i <= len1; i++) dp[i][0] = i;
    for (let j = 0; j <= len2; j++) dp[0][j] = j;
    for (let i = 1; i <= len1; i++) {
      for (let j = 1; j <= len2; j++) {
        const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return 1 - dp[len1][len2] / Math.max(len1, len2);
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function sanitizeWinAnsi(str) {
    return String(str || "")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/\u2026/g, "...")
      .replace(/\u2713|\u2714/g, "YES")
      .replace(/[^\x20-\x7E\n\r]/g, " ");
  }

  class StaticCISAnalyzer {
    constructor(pdfDoc) {
      this.pdfDoc = pdfDoc;
      this.pageCount = pdfDoc.numPages;
      this.wordsByPage = {};
      this.linesByPage = {};
      this.fullTextByPage = {};
      this.pagesMeta = [];
    }

    async prepare() {
      for (let p = 1; p <= this.pageCount; p++) {
        const page = await this.pdfDoc.getPage(p);
        const vp = page.getViewport({ scale: 1.0 });
        this.pagesMeta.push({ page: p, width: vp.width, height: vp.height });

        const tc = await page.getTextContent();
        const words = [];
        for (const item of tc.items) {
          const str = item.str || "";
          if (!str.trim()) continue;
          const tx = item.transform[4];
          const ty = item.transform[5];
          const fh = Math.hypot(item.transform[2], item.transform[3]) || item.height || 9;
          const rawW = item.width || 0;
          const [vx0, vy0] = typeof vp.convertToViewportPoint === "function"
            ? vp.convertToViewportPoint(tx, ty)
            : [tx, vp.height - ty];
          const [vx1] = typeof vp.convertToViewportPoint === "function"
            ? vp.convertToViewportPoint(tx + rawW, ty)
            : [tx + rawW, vy0];
          const totalW = Math.abs(vx1 - vx0) || Math.abs(rawW);
          const baseVx = Math.min(vx0, vx1);
          const yBase = vy0;
          const y0 = yBase - fh * 0.85;
          const y1 = yBase + fh * 0.15;

          const regex = /\S+/g;
          let match;
          const totalLen = Math.max(1, str.length);
          while ((match = regex.exec(str)) !== null) {
            const startRatio = match.index / totalLen;
            const endRatio = (match.index + match[0].length) / totalLen;
            const wx0 = baseVx + startRatio * totalW;
            const wx1 = baseVx + endRatio * totalW;
            words.push({
              x0: wx0,
              y0: y0,
              x1: Math.max(wx0 + 1, wx1),
              y1: y1,
              text: match[0],
            });
          }
        }
        this.wordsByPage[p] = words;

        // Group words into horizontal lines for phrase search
        const sorted = [...words].sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));
        const lines = [];
        for (const w of sorted) {
          let placed = false;
          for (let i = lines.length - 1; i >= 0 && i >= lines.length - 8; i--) {
            if (Math.abs(lines[i].yCenter - (w.y0 + w.y1) / 2) <= 4.0) {
              lines[i].words.push(w);
              placed = true;
              break;
            }
          }
          if (!placed) {
            lines.push({ yCenter: (w.y0 + w.y1) / 2, words: [w] });
          }
        }
        for (const ln of lines) {
          ln.words.sort((a, b) => a.x0 - b.x0);
        }
        this.linesByPage[p] = lines;
        this.fullTextByPage[p] = words.map((w) => w.text).join(" ");
      }
    }

    findAnchor(pageNum, phrases, opts = {}) {
      const occurrence = opts.occurrence ?? 0;
      const yMin = opts.yMin ?? 0;
      const yMax = opts.yMax ?? 900;
      const lines = this.linesByPage[pageNum] || [];

      for (const phrase of phrases) {
        const target = norm(phrase).toLowerCase();
        if (!target) continue;
        const hits = [];

        for (const ln of lines) {
          const segs = [];
          let full = "";
          for (let i = 0; i < ln.words.length; i++) {
            const w = ln.words[i];
            const wNorm = norm(w.text).toLowerCase();
            if (!wNorm) continue;
            if (full.length > 0) full += " ";
            const start = full.length;
            full += wNorm;
            segs.push({ start, end: full.length, word: w });
          }
          let pos = 0;
          while ((pos = full.indexOf(target, pos)) !== -1) {
            const matchEnd = pos + target.length;
            const matchedWords = segs.filter((s) => s.end > pos && s.start < matchEnd).map((s) => s.word);
            if (matchedWords.length > 0) {
              const x0 = Math.min(...matchedWords.map((w) => w.x0));
              const y0 = Math.min(...matchedWords.map((w) => w.y0));
              const x1 = Math.max(...matchedWords.map((w) => w.x1));
              const y1 = Math.max(...matchedWords.map((w) => w.y1));
              if (y0 >= yMin && y0 <= yMax) {
                hits.push({ x0, y0, x1, y1 });
              }
            }
            pos += target.length;
          }
        }

        hits.sort((a, b) => (Math.round(a.y0 * 10) - Math.round(b.y0 * 10)) || (a.x0 - b.x0));
        if (hits.length > occurrence) {
          return hits[occurrence];
        }
      }
      return null;
    }

    textInRect(pageNum, rect, excludePhrases = null) {
      const [rx0, ry0, rx1, ry1] = rect;
      const words = this.wordsByPage[pageNum] || [];
      const selected = [];
      for (const w of words) {
        const cx = (w.x0 + w.x1) / 2;
        const cy = (w.y0 + w.y1) / 2;
        if (cx >= rx0 && cx <= rx1 && cy >= ry0 && cy <= ry1) {
          selected.push(w);
        }
      }
      selected.sort((a, b) => (Math.round(a.y0 / 3.0) - Math.round(b.y0 / 3.0)) || (a.x0 - b.x0));
      let raw = selected.map((w) => w.text).join(" ");
      if (excludePhrases) {
        for (const ex of excludePhrases) {
          raw = raw.replace(new RegExp(escapeRegExp(ex), "ig"), " ");
        }
      }
      return norm(raw);
    }

    pageScale(pageNum) {
      const meta = this.pagesMeta[pageNum - 1] || { width: 595, height: 842 };
      const w = meta.width || 595;
      const h = meta.height || 842;
      return { sx: w / 595.0, sy: h / 842.0, width: w, height: h };
    }

    scaleRect(pageNum, rect, shift = null) {
      const { sx, sy } = this.pageScale(pageNum);
      const dx = shift ? shift.dx : 0;
      const dy = shift ? shift.dy : 0;
      return [rect[0] * sx + dx, rect[1] * sy + dy, rect[2] * sx + dx, rect[3] * sy + dy];
    }

    scalePt(pageNum, pt, shift = null) {
      const { sx, sy } = this.pageScale(pageNum);
      const dx = shift ? shift.dx : 0;
      const dy = shift ? shift.dy : 0;
      return [pt[0] * sx + dx, pt[1] * sy + dy];
    }

    getPageAnchorShift(pageNum, refs) {
      const { sx, sy } = this.pageScale(pageNum);
      for (const [phrases, refX, refY] of refs) {
        const anchor = this.findAnchor(pageNum, phrases, { yMin: 0, yMax: 900 });
        if (anchor) {
          const dx = anchor.x0 - refX * sx;
          const dy = anchor.y0 - refY * sy;
          if (Math.abs(dx) <= 65 && Math.abs(dy) <= 110) {
            return { dx, dy };
          }
        }
      }
      return { dx: 0, dy: 0 };
    }

    rightOf(pageNum, phrases, opts = {}) {
      const { sx, sy, width: pageW } = this.pageScale(pageNum);
      const width = (opts.width ?? 160) * sx;
      const height = (opts.height ?? 16) * sy;
      const dx = (opts.dx ?? 4) * sx;
      const dy = (opts.dy ?? -2) * sy;
      const scaledOpts = {
        ...opts,
        yMin: opts.yMin !== undefined ? Math.max(0, opts.yMin * sy - 25) : 0,
        yMax: opts.yMax !== undefined ? opts.yMax * sy + 25 : 950,
      };
      const fallback = this.scaleRect(pageNum, opts.fallback ?? [100, 100, 260, 116]);
      const anchor = this.findAnchor(pageNum, phrases, scaledOpts);
      let rect;
      if (!anchor) {
        rect = fallback;
      } else {
        const x0 = anchor.x1 + dx;
        const y0 = anchor.y0 + dy;
        rect = [x0, y0, Math.min(pageW - 20, x0 + width), y0 + height];
      }
      const val = this.textInRect(pageNum, rect, opts.excludePhrases);
      const pt = [rect[0] + 2, rect[3] - 4];
      return { val, rect, pt };
    }

    below(pageNum, phrases, opts = {}) {
      const { sx, sy, width: pageW } = this.pageScale(pageNum);
      const width = (opts.width ?? 200) * sx;
      const height = (opts.height ?? 18) * sy;
      const dx = (opts.dx ?? 0) * sx;
      const dy = (opts.dy ?? 2) * sy;
      const scaledOpts = {
        ...opts,
        yMin: opts.yMin !== undefined ? Math.max(0, opts.yMin * sy - 25) : 0,
        yMax: opts.yMax !== undefined ? opts.yMax * sy + 25 : 950,
      };
      const fallback = this.scaleRect(pageNum, opts.fallback ?? [100, 100, 300, 118]);
      const anchor = this.findAnchor(pageNum, phrases, scaledOpts);
      let rect;
      if (!anchor) {
        rect = fallback;
      } else {
        const x0 = anchor.x0 + dx;
        const y0 = anchor.y1 + dy;
        rect = [x0, y0, Math.min(pageW - 20, x0 + width), y0 + height];
      }
      const val = this.textInRect(pageNum, rect, opts.excludePhrases);
      const pt = [rect[0] + 2, rect[3] - 4];
      return { val, rect, pt };
    }

    _classifyArdomPage(upperText) {
      const t = upperText || "";
      if (!t.trim()) return null;
      if (
        t.includes("CANDIDATE PERSONAL INFORMATION") ||
        t.includes("CANDIDATE INFORMATION SHEET") ||
        (t.includes("NAME: (IN BLOCK LETTERS)") && (t.includes("DOMICILE STATE") || t.includes("FATHER'S NAME")))
      ) return 1;
      if (
        (t.includes("FAMILY") || t.includes("EDUCATIONAL") || t.includes("ACADEMIC")) &&
        (t.includes("UNIVERSITY") || t.includes("GRADUATION") || t.includes("COLLEGE") || t.includes("SCHOOL")) &&
        !t.includes("ESIC")
      ) return 2;
      if (t.includes("PHYSICAL DISABILITY") || t.includes("MAJOR SURGERY") || (t.includes("EMPLOYER NAME") && t.includes("HR MANAGER"))) return 3;
      if (t.includes("ACHIEVEMENTS OR INITIATIVES") || (t.includes("HOBBIES") && t.includes("STRENGTHS")) || (t.includes("DD / MM / YYYY") && !t.includes("ESIC"))) return 4;
      if (t.includes("CUG MOBILE") || t.includes("LAPTOP MODEL") || (t.includes("CONFIRM THAT I") && t.includes("ACCOUNT NUMBER"))) return 5;
      if (
        t.includes("TEMPORARY IDENTITY") ||
        (t.includes("INSURED PERSON") && t.includes("FATHER'S/HUSBAND'S")) ||
        (t.includes("BRANCH OFFICE") && t.includes("DISPENSARY") && !t.includes("ALLOTMENT")) ||
        (t.includes("ESIC") && t.includes("FORM-1")) ||
        (t.includes("FATHER'S/HUSBAND'S") && t.includes("PRESENT ADDRESS") && t.includes("PERMANENT ADDRESS"))
      ) return 6;
      if (t.includes("RECIPROCAL MEDICAL ARRANGEMENTS") || t.includes("DATE OF ALLOTMENT OF INS") || t.includes("DATE OF ISSUE OF T.I.C")) return 7;
      if (
        t.includes("1. NAME (IN BLOCK LETTERS)") ||
        (t.includes("6. ACCOUNT NO") && (t.includes("8. DATE OF JOINING") || t.includes("FATHER'S/HUSBAND'S"))) ||
        (t.includes("FORM 2") && (t.includes("PART - A") || t.includes("PART A")))
      ) return 8;
      if (
        (t.includes("PART - B") || t.includes("PART B") || t.includes("EPS")) &&
        (t.includes("IF NO FAMILY") || t.includes("SUBSCRIBER") || t.includes("DESIGNATION"))
      ) return 9;
      if (t.includes("A. I,") || (t.includes("CONTINGENT") && t.includes("PART C")) || (t.includes("COMPANY NOMINATION") && t.includes("PROPORTION"))) return 10;
      if (t.includes("NAME OF EMPLOYEE") && t.includes("PLACE:") && t.includes("DATE:") && !t.includes("GRATUITY") && !t.includes("UNDERTAKING")) return 11;
      if (t.includes("NON-DISCLOSURE") || (t.includes("S/O") && t.includes("I,") && !t.includes("GRATUITY") && !t.includes("FORM 'F'"))) return 12;
      if (t.includes("CONFIDENTIAL") && t.includes("NAME:") && !t.includes("GRATUITY") && !t.includes("UNDERTAKING")) return 14;
      if ((t.includes("UNDERTAKING") || t.includes("INTEGRITY")) && t.includes("PLACE:") && t.includes("DATE:")) return 15;
      if (t.includes("SHRI/SHRIMATI/KUMARI") || (t.includes("FORM 'F'") && t.includes("PROPORTION"))) return 16;
      if (t.includes("5. DEPARTMENT/BRANCH/SECTION") || t.includes("6. POST HELD WITH TICKET") || t.includes("EMPLOYER'S REFERENCE NO")) return 17;
      if ((t.includes("ACKNOWLEDGEMENT") || t.includes("RECEIPT")) && t.includes("DATE") && !t.includes("5. DEPARTMENT")) return 18;
      return null;
    }

    detectArdomPageMap() {
      const pdfToTpl = {};
      const tplToPdf = {};
      const t1 = norm(this.fullTextByPage[1] || "").toUpperCase();

      for (let p = 1; p <= this.pageCount; p++) {
        const tpl = this._classifyArdomPage(norm(this.fullTextByPage[p] || "").toUpperCase());
        if (tpl && !tplToPdf[tpl]) {
          pdfToTpl[p] = tpl;
          tplToPdf[tpl] = p;
        }
      }

      // Fast-path for full 18-page CIS kits in canonical order (preserves sparse pages)
      if (this.pageCount === 18 && (t1.includes("ARDOM") || t1.includes("CANDIDATE INFORMATION SHEET"))) {
        const outOfOrder = Object.entries(pdfToTpl).some(([p, tpl]) => Number(p) !== Number(tpl));
        if (!outOfOrder) {
          const fullMap = {};
          for (let i = 1; i <= 18; i++) fullMap[i] = i;
          return fullMap;
        }
      }

      // Sequential gap inference for subsets (e.g. pdf 1=tpl 6, pdf 3=tpl 8 -> pdf 2=tpl 7)
      for (let p = 1; p <= this.pageCount; p++) {
        if (pdfToTpl[p]) continue;
        const prevTpl = pdfToTpl[p - 1];
        const nextTpl = pdfToTpl[p + 1];
        if (prevTpl && nextTpl && nextTpl - prevTpl === 2 && !tplToPdf[prevTpl + 1]) {
          pdfToTpl[p] = prevTpl + 1;
          tplToPdf[prevTpl + 1] = p;
        } else if (prevTpl && prevTpl < 18 && !tplToPdf[prevTpl + 1] && (this.fullTextByPage[p] || "").trim().length > 20) {
          // Check if page p+1 continues sequentially (e.g. page 17 followed by page 18 ack)
          if (prevTpl === 17 && norm(this.fullTextByPage[p] || "").toUpperCase().includes("DATE")) {
            pdfToTpl[p] = 18;
            tplToPdf[18] = p;
          }
        }
      }

      return tplToPdf;
    }

    detectIsArdomKit() {
      if (this.pageCount < 1) return false;
      const tplMap = this.detectArdomPageMap();
      if (Object.keys(tplMap).length > 0) return true;
      for (let p = 1; p <= this.pageCount; p++) {
        const t = norm(this.fullTextByPage[p] || "").toUpperCase();
        if (t.includes("ARDOM") || t.includes("CANDIDATE INFORMATION SHEET")) return true;
      }
      return false;
    }

    analyze() {
      const tplMap = this.detectArdomPageMap();
      const isArdom = this.detectIsArdomKit();
      if (!isArdom) {
        return {
          is_ardom_template: false,
          page_count: this.pageCount,
          pages: this.pagesMeta,
          master_profile: {},
          fields: [],
          stats: { total: 0, filled: 0, missing: 0, errors: 0, autofillable: 0, employer: 0 },
          discrepancy_message:
            "This PDF does not appear to match the Ardom Towergen CIS template. You can still double-click anywhere on any page to add text and export.",
        };
      }
      const pg = (tplPg) => tplMap[tplPg] || null;

      const fields = [];
      const raw = {};

      const addField = (id, page, section, label, category, val, rect, pt, fontSize = 8.0) => {
        let cleanVal = norm(val);
        if ([":-", ":", "-", "................", "……………………"].includes(cleanVal)) cleanVal = "";
        if (/^[_.\-…\s]+$/.test(cleanVal)) cleanVal = "";
        cleanVal = cleanVal.replace(/^(MALE|FEMALE)(?=\d)/i, "");
        raw[id] = cleanVal;
        const status = category === "employer" && !cleanVal ? "employer" : cleanVal ? "filled" : "missing";
        const tplMatch = /^p(\d+)_/.exec(id);
        const f = {
          id,
          page,
          template_page: tplMatch ? Number(tplMatch[1]) : page,
          section,
          label,
          category,
          current_value: cleanVal,
          status,
          issue_message:
            status !== "missing"
              ? ""
              : category === "mandatory"
              ? "Not filled by candidate"
              : "Optional / conditional field blank",
          suggested_value: "",
          insert_point: pt,
          rect,
          replace_existing: false,
          font_size: fontSize,
        };
        fields.push(f);
        return f;
      };

      const readScaled = (pdfPg, rect, shift = null) => this.textInRect(pdfPg, this.scaleRect(pdfPg, rect, shift));
      const addScaledField = (id, pdfPg, section, label, cat, readRect, boxRect, pt, fontSize = 8.0, shift = null) => {
        const sRead = this.scaleRect(pdfPg, readRect, shift);
        const sBox = this.scaleRect(pdfPg, boxRect, shift);
        const sPt = this.scalePt(pdfPg, pt, shift);
        return addField(id, pdfPg, section, label, cat, this.textInRect(pdfPg, sRead), sBox, sPt, fontSize);
      };

      // =====================================================================
      // PAGE 1
      // =====================================================================
      const p1 = pg(1);
      if (p1) {
        let o;
        o = this.rightOf(p1, ["Name: (in Block Letters) :-", "Name: (in Block Letters)"], { width: 220, height: 16, fallback: [180, 175, 400, 191] });
        addField("p1_name", p1, "Personal Info", "Candidate Name (Block Letters)", "mandatory", o.val, o.rect, o.pt);

        o = this.below(p1, ["Gender:"], { width: 120, height: 20, dx: 20, dy: 4, fallback: [60, 205, 180, 225] });
        addField("p1_gender", p1, "Personal Info", "Gender", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Known by another name?"], { width: 80, height: 16, fallback: [390, 200, 470, 218] });
        addField("p1_known_other", p1, "Personal Info", "Known by another name?", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Father's Name"], { width: 190, height: 15, fallback: [110, 232, 300, 247] });
        addField("p1_father_name", p1, "Personal Info", "Father's Name", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Mother's Name"], { width: 180, height: 15, fallback: [365, 232, 545, 247] });
        addField("p1_mother_name", p1, "Personal Info", "Mother's Name", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Date of Birth: (DD-MMM-YY)", "Date of Birth:"], { width: 140, height: 15, yMax: 280, fallback: [165, 247, 300, 262] });
        addField("p1_dob", p1, "Personal Info", "Date of Birth", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Place of birth:"], { width: 150, height: 15, fallback: [365, 247, 515, 262] });
        addField("p1_pob", p1, "Personal Info", "Place of Birth", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Domicile State:"], { width: 170, height: 15, fallback: [110, 262, 280, 277] });
        addField("p1_domicile", p1, "Personal Info", "Domicile State", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Nationality:"], { width: 140, height: 15, fallback: [355, 262, 495, 277] });
        addField("p1_nationality", p1, "Personal Info", "Nationality", "mandatory", o.val, o.rect, o.pt);

        o = this.below(p1, ["Residence No/ Emergency Contact No:"], { width: 160, height: 18, dy: 2, fallback: [48, 290, 208, 308] });
        addField("p1_emergency_no", p1, "Personal Info", "Residence / Emergency Contact No", "mandatory", o.val, o.rect, o.pt);

        o = this.below(p1, ["Email Id:"], { width: 220, height: 18, dy: 2, yMax: 320, fallback: [305, 290, 525, 308] });
        addField("p1_email", p1, "Personal Info", "Email ID", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Mobile No. +91-"], { width: 140, height: 16, fallback: [120, 308, 260, 324] });
        addField("p1_mobile", p1, "Personal Info", "Mobile No.", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Blood Group:"], { width: 80, height: 16, dx: -2, fallback: [355, 308, 435, 324] });
        addField("p1_blood_group", p1, "Personal Info", "Blood Group", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Passport No:"], { width: 150, height: 15, fallback: [105, 324, 255, 339] });
        addField("p1_passport", p1, "Personal Info", "Passport No (NA if none)", "conditional", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["PAN No.:"], { width: 150, height: 15, fallback: [350, 324, 500, 339] });
        addField("p1_pan", p1, "Personal Info", "PAN No.", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Previous UAN No.:"], { width: 130, height: 15, fallback: [125, 339, 255, 354] });
        addField("p1_prev_uan", p1, "Personal Info", "Previous UAN No. (NA if none)", "conditional", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Previous ESI (IP Number):"], { width: 120, height: 15, fallback: [410, 339, 530, 354] });
        addField("p1_prev_esi", p1, "Personal Info", "Previous ESI (IP Number)", "conditional", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Marital status:"], { width: 80, height: 15, fallback: [105, 354, 185, 369] });
        o.val = o.val.replace(/^-+\s*/, "");
        addField("p1_marital", p1, "Personal Info", "Marital Status", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Date of marriage:"], { width: 70, height: 15, fallback: [260, 354, 330, 369] });
        o.val = o.val.replace(/^-+$/, "").trim();
        addField("p1_marriage_date", p1, "Personal Info", "Date of Marriage (if Married)", "optional", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Name of Spouse, if Married:"], { width: 140, height: 15, fallback: [430, 354, 560, 369] });
        o.val = o.val.replace(/^-+$/, "").trim();
        addField("p1_spouse_name", p1, "Personal Info", "Name of Spouse (if Married)", "optional", o.val, o.rect, o.pt);

        // Current Address
        o = this.rightOf(p1, ["Current Address:", "Current Address"], { width: 340, height: 14, dy: -1, fallback: [115, 379, 455, 393] });
        addField("p1_curr_addr", p1, "Current Address", "Current Address", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["City:", "City"], { width: 120, height: 13, occurrence: 0, yMin: 380, yMax: 420, fallback: [65, 392, 185, 405] });
        addField("p1_curr_city", p1, "Current Address", "Current City", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["State:"], { width: 160, height: 13, occurrence: 0, yMin: 380, yMax: 420, fallback: [245, 392, 405, 405] });
        addField("p1_curr_state", p1, "Current Address", "Current State", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Pin:"], { width: 100, height: 14, occurrence: 0, yMin: 395, yMax: 430, fallback: [65, 405, 165, 419] });
        addField("p1_curr_pin", p1, "Current Address", "Current Pin Code", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Nearest Landmark:"], { width: 180, height: 32, occurrence: 0, yMin: 395, yMax: 440, fallback: [295, 405, 475, 423] });
        addField("p1_curr_landmark", p1, "Current Address", "Current Nearest Landmark", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Contact Person at the address if any:"], { width: 180, height: 15, fallback: [195, 428, 375, 443] });
        addField("p1_curr_contact", p1, "Current Address", "Current Contact Person", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Relationship with contact person:"], { width: 160, height: 15, occurrence: 0, yMin: 430, yMax: 470, fallback: [180, 443, 340, 458] });
        addField("p1_curr_rel", p1, "Current Address", "Relationship with Current Contact", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Mobile No.", "Mobile No"], { width: 140, height: 15, occurrence: 0, yMin: 455, yMax: 485, fallback: [340, 458, 480, 473] });
        addField("p1_curr_mobile", p1, "Current Address", "Current Contact Mobile", "mandatory", o.val, o.rect, o.pt);

        o = this.below(p1, ["Nature of Location:"], { width: 140, height: 15, dy: 2, fallback: [48, 485, 188, 500] });
        addField("p1_curr_nature", p1, "Current Address", "Current Location Nature (Owned/Rented)", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["conducting the verification, if any:"], { width: 120, height: 16, occurrence: 0, yMin: 475, yMax: 515, fallback: [425, 482, 545, 498] });
        addField("p1_curr_time", p1, "Current Address", "Current Preferred Verification Time", "optional", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Residing Since:"], { width: 140, height: 15, fallback: [110, 502, 250, 517] });
        addField("p1_residing_since", p1, "Current Address", "Residing Since", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Residing till:"], { width: 140, height: 15, fallback: [355, 502, 495, 517] });
        addField("p1_residing_till", p1, "Current Address", "Residing Till", "conditional", o.val, o.rect, o.pt);

        // Permanent Address
        o = this.rightOf(p1, ["Permanent Address:"], { width: 340, height: 14, dy: -1, yMin: 520, fallback: [120, 535, 460, 549] });
        addField("p1_perm_addr", p1, "Permanent Address", "Permanent Address", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["City:", "City"], { width: 120, height: 13, occurrence: 0, yMin: 540, yMax: 575, fallback: [65, 548, 185, 561] });
        addField("p1_perm_city", p1, "Permanent Address", "Permanent City", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["State:"], { width: 160, height: 13, occurrence: 0, yMin: 540, yMax: 575, fallback: [245, 548, 405, 561] });
        addField("p1_perm_state", p1, "Permanent Address", "Permanent State", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Pin:"], { width: 100, height: 14, occurrence: 0, yMin: 555, yMax: 590, fallback: [65, 561, 165, 575] });
        addField("p1_perm_pin", p1, "Permanent Address", "Permanent Pin Code", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Nearest Landmark:"], { width: 180, height: 16, occurrence: 0, yMin: 555, yMax: 590, fallback: [295, 561, 475, 577] });
        addField("p1_perm_landmark", p1, "Permanent Address", "Permanent Nearest Landmark", "conditional", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Name of the contact person at the address:"], { width: 180, height: 15, fallback: [215, 588, 395, 603] });
        addField("p1_perm_contact", p1, "Permanent Address", "Permanent Contact Person", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Relationship with contact person:"], { width: 160, height: 15, occurrence: 0, yMin: 595, yMax: 635, fallback: [180, 605, 340, 620] });
        addField("p1_perm_rel", p1, "Permanent Address", "Relationship with Permanent Contact", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p1, ["Mobile No.", "Mobile No"], { width: 140, height: 15, occurrence: 0, yMin: 615, yMax: 650, fallback: [340, 621, 480, 636] });
        addField("p1_perm_mobile", p1, "Permanent Address", "Permanent Contact Mobile", "mandatory", o.val, o.rect, o.pt);

        o = this.below(p1, ["Is it Rented/Owned/Others:"], { width: 140, height: 15, dy: 2, fallback: [48, 646, 188, 661] });
        addField("p1_perm_nature", p1, "Permanent Address", "Permanent Location Nature", "mandatory", o.val, o.rect, o.pt);

        const stayRect = this.scaleRect(p1, [302, 668, 535, 710]);
        let stayVal = this.textInRect(p1, stayRect);
        stayVal = norm(stayVal.replace(/\b(I|II|Iii|iii|to)\b/g, " ").replace(/[.…]+/g, " "));
        addField("p1_perm_stay", p1, "Permanent Address", "Period of stay at Permanent Address (or NA)", "mandatory", stayVal, stayRect, this.scalePt(p1, [315, 682]));
      }

      // =====================================================================
      // PAGE 2
      // =====================================================================
      const p2 = pg(2);
      if (p2) {
        const f1Name = readScaled(p2, [72, 102, 222, 124]);
        const f1Dob = readScaled(p2, [360, 102, 446, 124]);
        const f1Occ = readScaled(p2, [446, 102, 548, 124]);
        addField("p2_fam1_name", p2, "Family Details", "Family Member 1 Name", "mandatory", f1Name, this.scaleRect(p2, [72, 104, 220, 122]), this.scalePt(p2, [75, 118]));
        addField("p2_fam1_dob", p2, "Family Details", "Family Member 1 DOB", "mandatory", f1Dob, this.scaleRect(p2, [360, 104, 445, 122]), this.scalePt(p2, [362, 118]));
        addField("p2_fam1_occ", p2, "Family Details", "Family Member 1 Occupation", "mandatory", f1Occ, this.scaleRect(p2, [446, 104, 545, 122]), this.scalePt(p2, [449, 118]));

        const f2Name = readScaled(p2, [72, 124, 222, 145]);
        const f2Age = readScaled(p2, [282, 124, 315, 145]);
        const f2Dob = readScaled(p2, [360, 124, 446, 145]);
        const f2Occ = readScaled(p2, [446, 124, 548, 145]);
        const f3Name = readScaled(p2, [72, 145, 222, 165]);
        const f3Age = readScaled(p2, [282, 145, 315, 165]);

        addField("p2_fam2_name", p2, "Family Details", "Family Member 2 Name", "conditional", f2Name, this.scaleRect(p2, [72, 125, 220, 143]), this.scalePt(p2, [75, 139]));
        const fam2AgeFr = addField("p2_fam2_age", p2, "Family Details", "Family Member 2 Age", f2Name ? "mandatory" : "optional", f2Age, this.scaleRect(p2, [282, 125, 315, 143]), this.scalePt(p2, [285, 139]));
        if (f2Name && !f2Age && f3Age && !f3Name) {
          fam2AgeFr.status = "error";
          fam2AgeFr.issue_message = `Age '${f3Age}' appears shifted down into Row 3 instead of Row 2`;
          fam2AgeFr.suggested_value = f3Age;
        }
        addField("p2_fam2_dob", p2, "Family Details", "Family Member 2 DOB", f2Name ? "mandatory" : "optional", f2Dob, this.scaleRect(p2, [360, 125, 445, 143]), this.scalePt(p2, [362, 139]));
        addField("p2_fam2_occ", p2, "Family Details", "Family Member 2 Occupation", f2Name ? "mandatory" : "optional", f2Occ, this.scaleRect(p2, [446, 125, 545, 143]), this.scalePt(p2, [449, 139]));
        if (f3Age && !f3Name) {
          const f3AgeFr = addField("p2_fam3_stray_age", p2, "Family Details", "Row 3 Shifted Age (Erase)", "mandatory", f3Age, this.scaleRect(p2, [282, 145, 315, 165]), this.scalePt(p2, [285, 159]));
          f3AgeFr.status = "error";
          f3AgeFr.issue_message = `Shifted age '${f3Age}' in Row 3 — click Erase to remove`;
          f3AgeFr.replace_existing = true;
        }

        const e1School = readScaled(p2, [45, 330, 145, 365]);
        const e1Univ = readScaled(p2, [145, 330, 238, 365]);
        let e1Deg = readScaled(p2, [238, 330, 310, 365]);
        if (/^(FULL|PART)\s+TIME$/i.test(e1Deg)) e1Deg = "";
        addField("p2_edu1_school", p2, "Education", "Education Row 1 School/College", "mandatory", e1School, this.scaleRect(p2, [45, 332, 145, 362]), this.scalePt(p2, [48, 348]));
        addField("p2_edu1_univ", p2, "Education", "Education Row 1 University Name", "mandatory", e1Univ, this.scaleRect(p2, [145, 332, 238, 362]), this.scalePt(p2, [148, 348]));
        const e1DegFr = addField("p2_edu1_deg", p2, "Education", "Education Row 1 Degree & Full/Part Time", "mandatory", e1Deg, this.scaleRect(p2, [238, 332, 310, 362]), this.scalePt(p2, [240, 348]));
        if (e1Deg && !e1Deg.toUpperCase().includes("FULL") && !e1Deg.toUpperCase().includes("PART")) {
          e1DegFr.status = "error";
          e1DegFr.issue_message = "Full Time / Part Time not specified";
          e1DegFr.suggested_value = `${e1Deg} (FULL TIME)`;
          e1DegFr.replace_existing = true;
        }

        const e2School = readScaled(p2, [45, 365, 145, 405]);
        const e2Univ = readScaled(p2, [145, 365, 238, 405]);
        let e2Deg = readScaled(p2, [238, 365, 310, 405]);
        if (/^(FULL|PART)\s+TIME$/i.test(e2Deg)) e2Deg = "";
        const e2From = readScaled(p2, [310, 365, 355, 405]);
        const e2To = readScaled(p2, [355, 365, 398, 405]);

        addField("p2_edu2_school", p2, "Education", "Education Row 2 School/College", "conditional", e2School, this.scaleRect(p2, [45, 367, 145, 403]), this.scalePt(p2, [48, 385]));
        addField("p2_edu2_univ", p2, "Education", "Education Row 2 University Name", e2School ? "mandatory" : "optional", e2Univ, this.scaleRect(p2, [145, 367, 238, 403]), this.scalePt(p2, [148, 385]));
        const e2DegFr = addField("p2_edu2_deg", p2, "Education", "Education Row 2 Degree & Full/Part Time", e2School ? "mandatory" : "optional", e2Deg, this.scaleRect(p2, [238, 367, 310, 403]), this.scalePt(p2, [240, 385]));
        if (e2Deg && !e2Deg.toUpperCase().includes("FULL") && !e2Deg.toUpperCase().includes("PART")) {
          e2DegFr.status = "error";
          e2DegFr.issue_message = "Full Time / Part Time not specified";
          e2DegFr.suggested_value = `${e2Deg} (FULL TIME)`;
          e2DegFr.replace_existing = true;
        }

        const e2DatesFr = addField(
          "p2_edu2_dates",
          p2,
          "Education",
          "Education Row 2 Dates Attended (From - To)",
          e2School ? "mandatory" : "optional",
          e2From || e2To ? `${e2From} to ${e2To}`.trim() : "",
          this.scaleRect(p2, [310, 367, 398, 403]),
          this.scalePt(p2, [312, 385])
        );
        if (e2From && e2To && e2From === e2To) {
          e2DatesFr.status = "error";
          e2DatesFr.issue_message = `From and To dates are identical (${e2From}); verify actual course duration`;
        }

        const e3School = readScaled(p2, [45, 405, 145, 445]);
        const e3Year = readScaled(p2, [455, 405, 510, 445]);
        if (e3Year && !e3School) {
          fields.push({
            id: "p2_edu3_stray",
            page: p2,
            template_page: 2,
            section: "Education",
            label: "Education Row 3 Stray Entry",
            category: "mandatory",
            current_value: e3Year,
            status: "error",
            issue_message: `Stray year '${e3Year}' in Row 3 with no qualification details`,
            suggested_value: "",
            insert_point: this.scalePt(p2, [458, 422]),
            rect: this.scaleRect(p2, [455, 407, 508, 443]),
            replace_existing: true,
            font_size: 8.0,
          });
        }
      }

      // =====================================================================
      // PAGE 3
      // =====================================================================
      const p3 = pg(3);
      if (p3) {
        let o = this.below(p3, ["Employer name:"], { width: 180, height: 16, occurrence: 0, yMax: 260, fallback: [48, 108, 228, 124] });
        const hasEmp1 = Boolean(o.val);
        addField("p3_emp1_name", p3, "Employment Record 1", "Employer Name", "conditional", o.val, o.rect, o.pt);

        if (hasEmp1) {
          o = this.below(p3, ["Employee ID"], { width: 100, height: 34, occurrence: 0, yMax: 140, fallback: [260, 108, 360, 124] });
          addField("p3_emp1_id", p3, "Employment Record 1", "Employee ID", "conditional", o.val, o.rect, o.pt);

          o = this.below(p3, ["From (mm/yy)"], { width: 90, height: 34, occurrence: 0, yMax: 140, fallback: [360, 108, 450, 124] });
          addField("p3_emp1_from", p3, "Employment Record 1", "From (mm/yy)", "mandatory", o.val, o.rect, o.pt);

          o = this.below(p3, ["To (mm/yy)"], { width: 90, height: 34, occurrence: 0, yMax: 140, fallback: [455, 108, 545, 124] });
          addField("p3_emp1_to", p3, "Employment Record 1", "To (mm/yy)", "mandatory", o.val, o.rect, o.pt);

          o = this.rightOf(p3, ["Phone Number"], { width: 100, height: 15, occurrence: 0, yMin: 110, yMax: 170, fallback: [455, 130, 550, 145] });
          addField("p3_emp1_phone", p3, "Employment Record 1", "Employer Phone Number", "mandatory", o.val, o.rect, o.pt);

          o = this.rightOf(p3, ["Postal Code:"], { width: 100, height: 14, occurrence: 0, yMin: 135, yMax: 175, fallback: [480, 148, 555, 162] });
          addField("p3_emp1_postal", p3, "Employment Record 1", "Employer Postal Code", "mandatory", o.val, o.rect, o.pt);

          o = this.below(p3, ["Supervisor Name & Title"], { width: 230, height: 16, occurrence: 0, yMin: 200, yMax: 255, fallback: [48, 232, 278, 248] });
          addField("p3_emp1_sup_name", p3, "Employment Record 1", "Supervisor Name & Title", "mandatory", o.val, o.rect, o.pt);

          o = this.below(p3, ["HR Manager Name"], { width: 180, height: 16, occurrence: 0, yMin: 200, yMax: 255, fallback: [360, 232, 540, 248] });
          addField("p3_emp1_hr_name", p3, "Employment Record 1", "HR Manager Name", "mandatory", o.val, o.rect, o.pt);

          o = this.below(p3, ["Supervisor's Phone Number"], { width: 230, height: 16, occurrence: 0, yMin: 235, yMax: 285, fallback: [48, 263, 278, 279] });
          addField("p3_emp1_sup_phone", p3, "Employment Record 1", "Supervisor's Phone Number", "mandatory", o.val, o.rect, o.pt);

          o = this.below(p3, ["HR Manager Phone Number"], { width: 180, height: 16, occurrence: 0, yMin: 235, yMax: 285, fallback: [360, 263, 540, 279] });
          addField("p3_emp1_hr_phone", p3, "Employment Record 1", "HR Manager Phone Number", "mandatory", o.val, o.rect, o.pt);
        }

        o = this.below(p3, ["Employer name:"], { width: 180, height: 16, occurrence: 0, yMin: 290, yMax: 370, fallback: [48, 330, 228, 346] });
        addField("p3_emp2_name", p3, "Employment Record 2", "Employer 2 Name (Optional)", "optional", o.val, o.rect, o.pt);

        o = this.rightOf(p3, ["Physical Disability Y/N):"], { width: 80, height: 14, fallback: [150, 528, 230, 542] });
        addField("p3_med_disab", p3, "Medical History", "Physical Disability (Y/N)", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p3, ["Major surgery undergone, if any:"], { width: 200, height: 14, fallback: [180, 544, 380, 558] });
        addField("p3_med_surgery", p3, "Medical History", "Major Surgery Undergone", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p3, ["Major illness suffered in the past 3 years, if any:"], { width: 200, height: 14, fallback: [240, 560, 440, 574] });
        addField("p3_med_illness", p3, "Medical History", "Major Illness in Past 3 Years", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p3, ["Name:"], { width: 180, height: 14, occurrence: 0, yMin: 590, yMax: 630, fallback: [85, 600, 265, 614] });
        addField("p3_rel_ardom", p3, "Relatives at Ardom", "Relative working at Ardom (NA if none)", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p3, ["Relationship:"], { width: 180, height: 14, occurrence: 0, yMin: 605, yMax: 645, fallback: [110, 614, 280, 628] });
        addField("p3_rel_ardom_rel", p3, "Relatives at Ardom", "Relative Relationship", "optional", o.val, o.rect, o.pt);

        addScaledField("p3_hindi_speak", p3, "Languages", "Hindi - Speak (Y/N)", "mandatory", [415, 672, 545, 696], [415, 674, 545, 694], [422, 690]);
        const l3Rect = this.scaleRect(p3, [88, 725, 160, 745]);
        addField("p3_lang3_name", p3, "Languages", "Language 3 Name (Optional)", "optional", this.textInRect(p3, l3Rect).replace(/3_+/g, ""), this.scaleRect(p3, [88, 726, 160, 743]), this.scalePt(p3, [90, 740]));
        const l4Rect = this.scaleRect(p3, [88, 745, 160, 765]);
        addField("p3_lang4_name", p3, "Languages", "Language 4 Name (Optional)", "optional", this.textInRect(p3, l4Rect).replace(/4_+/g, ""), this.scaleRect(p3, [88, 746, 160, 763]), this.scalePt(p3, [90, 760]));
      }

      // =====================================================================
      // PAGE 4
      // =====================================================================
      const p4 = pg(4);
      if (p4) {
        addScaledField("p4_ref1_name", p4, "References", "Reference 1 - Name", "mandatory", [185, 70, 365, 95], [188, 72, 360, 92], [192, 86]);
        addScaledField("p4_ref1_comp", p4, "References", "Reference 1 - Company/College", "mandatory", [185, 95, 365, 125], [188, 98, 360, 122], [192, 114]);
        addScaledField("p4_ref1_desig", p4, "References", "Reference 1 - Designation", "mandatory", [185, 125, 365, 155], [188, 128, 360, 152], [192, 144]);
        addScaledField("p4_ref1_email", p4, "References", "Reference 1 - Email ID", "mandatory", [185, 155, 365, 185], [188, 158, 360, 182], [192, 174]);
        addScaledField("p4_ref1_mob", p4, "References", "Reference 1 - Mobile No.", "mandatory", [185, 185, 365, 218], [188, 188, 360, 214], [192, 204]);

        addScaledField("p4_ref2_name", p4, "References", "Reference 2 - Name", "mandatory", [365, 70, 548, 95], [370, 72, 545, 92], [374, 86]);
        addScaledField("p4_ref2_comp", p4, "References", "Reference 2 - Company/College", "mandatory", [365, 95, 548, 125], [370, 98, 545, 122], [374, 114]);
        addScaledField("p4_ref2_desig", p4, "References", "Reference 2 - Designation", "mandatory", [365, 125, 548, 155], [370, 128, 545, 152], [374, 144]);
        addScaledField("p4_ref2_email", p4, "References", "Reference 2 - Email ID", "mandatory", [365, 155, 548, 185], [370, 158, 545, 182], [374, 174]);
        addScaledField("p4_ref2_mob", p4, "References", "Reference 2 - Mobile No.", "mandatory", [365, 185, 548, 218], [370, 188, 545, 214], [374, 204]);

        let o = this.below(p4, ["Achievements or initiatives:"], { width: 480, height: 20, dy: 2, fallback: [48, 275, 528, 295] });
        addField("p4_achievements", p4, "Personal Profile (Optional)", "Achievements or Initiatives", "optional", o.val, o.rect, o.pt);

        o = this.below(p4, ["Hobbies:"], { width: 480, height: 20, dy: 2, fallback: [48, 310, 528, 330] });
        addField("p4_hobbies", p4, "Personal Profile (Optional)", "Hobbies", "optional", o.val, o.rect, o.pt);

        o = this.below(p4, ["Strengths:"], { width: 480, height: 20, dy: 2, fallback: [48, 345, 528, 365] });
        addField("p4_strengths", p4, "Personal Profile (Optional)", "Strengths", "optional", o.val, o.rect, o.pt);

        o = this.below(p4, ["Weakness:"], { width: 480, height: 20, dy: 2, fallback: [48, 378, 528, 398] });
        addField("p4_weakness", p4, "Personal Profile (Optional)", "Weakness", "optional", o.val, o.rect, o.pt);

        o = this.below(p4, ["dd / mm / yyyy"], { width: 120, height: 20, dy: 4, fallback: [455, 558, 545, 578] });
        addField("p4_date", p4, "Authorization", "Authorization Date", "mandatory", o.val, o.rect, o.pt);
      }

      // =====================================================================
      // PAGE 5
      // =====================================================================
      const p5 = pg(5);
      if (p5) {
        let o;
        const p5DateRect = this.scaleRect(p5, [450, 34, 560, 52]);
        const p5DateVal = this.textInRect(p5, p5DateRect).replace(/[.…]+/g, "").replace(/\bDate\b/gi, "").trim();
        addField("p5_date_top", p5, "Bank & Joining Declaration", "Declaration Date", "mandatory", p5DateVal, p5DateRect, this.scalePt(p5, [455, 48]));

        const p5NameRect = this.scaleRect(p5, [138, 168, 336, 184]);
        const p5NameVal = this.textInRect(p5, p5NameRect)
          .replace(/will join my duties.*$/i, "")
          .replace(/\(name\)/gi, "")
          .replace(/_/g, "")
          .replace(/^I\b\s*/i, "")
          .trim();
        addField("p5_name", p5, "Bank & Joining Declaration", "Candidate Name", "mandatory", p5NameVal, p5NameRect, this.scalePt(p5, [142, 180]));

        o = this.rightOf(p5, ["with effect from."], { width: 90, height: 16, fallback: [175, 184, 265, 200] });
        o.val = o.val.replace(/\(Date\)\.?|_/gi, "").trim();
        addField("p5_doj", p5, "Bank & Joining Declaration", "Date of Joining", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p5, ["Account Number:"], { width: 150, height: 16, fallback: [115, 224, 265, 240] });
        o.val = o.val.replace(/_/g, "").replace(/^-+/, "").trim();
        o.pt = [o.pt[0], o.pt[1] - 6];
        addField("p5_bank_ac", p5, "Bank & Joining Declaration", "Bank Account Number", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p5, ["IFSC Code:"], { width: 130, height: 16, fallback: [325, 224, 455, 240] });
        o.val = o.val.replace(/_/g, "").replace(/^-+/, "").trim();
        o.pt = [o.pt[0], o.pt[1] - 6];
        addField("p5_ifsc", p5, "Bank & Joining Declaration", "IFSC Code", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p5, ["Bank:"], { width: 150, height: 16, yMin: 240, yMax: 275, fallback: [75, 248, 225, 264] });
        o.val = o.val.replace(/_/g, "").trim();
        o.pt = [o.pt[0], o.pt[1] - 6];
        addField("p5_bank_name", p5, "Bank & Joining Declaration", "Bank Name", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p5, ["CUG Mobile No. (Issued by Ardom):"], { width: 180, height: 15, fallback: [220, 400, 420, 415] });
        addField("p5_asset_cug", p5, "Assets Issued", "1. CUG Mobile No. (Employer/NA)", "employer", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p5, ["Laptop Model/Sl. No."], { width: 180, height: 15, dx: 8, fallback: [170, 420, 390, 435] });
        addField("p5_asset_laptop", p5, "Assets Issued", "2. Laptop Model/Sl. No. (Employer/NA)", "employer", o.val.replace(/^No\.?|_+/gi, "").trim(), o.rect, o.pt);

        o = this.rightOf(p5, ["Tool Kit"], { width: 200, height: 15, yMin: 425, yMax: 470, fallback: [115, 440, 340, 455] });
        addField("p5_asset_toolkit", p5, "Assets Issued", "3. Tool Kit (Employer/NA)", "employer", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p5, ["Other Assets (if Any)"], { width: 200, height: 15, fallback: [165, 460, 385, 475] });
        addField("p5_asset_other", p5, "Assets Issued", "4. Other Assets (Employer/NA)", "employer", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p5, ["Name:"], { width: 220, height: 16, occurrence: 0, yMin: 650, yMax: 720, fallback: [105, 675, 325, 691] });
        addField("p5_sig_name", p5, "Bank & Joining Declaration", "Signatory Name", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p5, ["Current Address:"], { width: 340, height: 20, yMin: 680, fallback: [115, 708, 455, 728] });
        addField("p5_addr", p5, "Bank & Joining Declaration", "Current Address", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p5, ["Mobile No."], { width: 180, height: 16, occurrence: 0, yMin: 720, yMax: 780, fallback: [105, 745, 285, 761] });
        addField("p5_mobile", p5, "Bank & Joining Declaration", "Mobile No.", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);
      }

      // =====================================================================
      // PAGE 6: ESIC Form-1
      // =====================================================================
      const p6 = pg(6);
      if (p6) {
        const p6Shift = this.getPageAnchorShift(p6, [
          [["Name in block letters"], 49, 158],
          [["Branch Office"], 49, 331],
          [["Employer's Code No."], 326, 140],
        ]);
        addScaledField("p6_name", p6, "ESIC Form-1", "Insured Person Name (Field 2)", "mandatory", [132, 150, 315, 167], [132, 150, 315, 167], [135, 163], 8.0, p6Shift);
        addScaledField("p6_father", p6, "ESIC Form-1", "Father's/Husband's Name (Field 3)", "mandatory", [132, 168, 315, 185], [132, 168, 315, 185], [135, 181], 8.0, p6Shift);
        const p6DobVal = readScaled(p6, [45, 200, 216, 222], p6Shift)
          .replace(/\b(DD|MMM|YY|Day|Month|Year)\b/gi, "").replace(/\s+/g, " ").trim();
        addField("p6_dob", p6, "ESIC Form-1", "Date of Birth (Field 4)", "mandatory", p6DobVal, this.scaleRect(p6, [138, 202, 216, 221], p6Shift), this.scalePt(p6, [142, 217], p6Shift));
        addScaledField("p6_pres_addr", p6, "ESIC Form-1", "Present Address (Field 7)", "mandatory", [45, 261, 188, 283], [45, 261, 188, 283], [48, 276], 8.0, p6Shift);
        addScaledField("p6_perm_addr", p6, "ESIC Form-1", "Permanent Address (Field 8)", "mandatory", [194, 261, 316, 283], [194, 261, 316, 283], [197, 276], 8.0, p6Shift);

        const ipEmail = readScaled(p6, [122, 304, 190, 321], p6Shift);
        const ipFr = addField("p6_ip_email", p6, "ESIC Form-1", "Insured Person Phone/Email (Sec A)", "mandatory", ipEmail, this.scaleRect(p6, [122, 304, 190, 321], p6Shift), this.scalePt(p6, [124, 317], p6Shift), 7.0);
        const valBEmail = readScaled(p6, [420, 318, 560, 340], p6Shift);
        if (valBEmail.includes("@") && !ipEmail) {
          ipFr.status = "error";
          ipFr.issue_message = `Email '${valBEmail}' was mistakenly placed in Employer Sec B (12c) instead of Sec A`;
          ipFr.suggested_value = valBEmail;
        }
        if (valBEmail) {
          const bEmailFr = addField("p6_secb_email", p6, "ESIC Form-1", "Sec B (12c) Employer Email", "employer", valBEmail, this.scaleRect(p6, [420, 320, 560, 338], p6Shift), this.scalePt(p6, [422, 334], p6Shift), 7.0);
          if (valBEmail.includes("@") && raw.p1_email && valBEmail.toUpperCase() === raw.p1_email.toUpperCase()) {
            bEmailFr.status = "error";
            bEmailFr.issue_message = "Candidate email placed in Employer Sec B — click Erase to remove";
            bEmailFr.replace_existing = true;
          }
        }

        addScaledField("p6_doj", p6, "ESIC Form-1", "Date of Appointment (Field 10)", "mandatory", [385, 158, 560, 177], [430, 158, 560, 177], [433, 172], 8.0, p6Shift);
        addScaledField("p6_nom_name", p6, "ESIC Form-1", "ESIC Nominee Name (Sec c)", "mandatory", [45, 377, 190, 399], [45, 377, 190, 399], [49, 392], 8.0, p6Shift);
        addScaledField("p6_nom_rel", p6, "ESIC Form-1", "ESIC Nominee Relationship (Sec c)", "mandatory", [191, 377, 320, 399], [191, 377, 320, 399], [195, 392], 8.0, p6Shift);
        addScaledField("p6_nom_addr", p6, "ESIC Form-1", "ESIC Nominee Address (Sec c)", "mandatory", [340, 377, 550, 399], [340, 377, 550, 399], [344, 392], 8.0, p6Shift);

        addScaledField("p6_tic_name", p6, "ESIC Temp ID Card", "Temp ID Card Name", "mandatory", [170, 610, 340, 628], [172, 611, 338, 627], [174, 624], 8.0, p6Shift);
        addScaledField("p6_emp_code", p6, "ESIC Form-1", "Employer's Code No. (Field 9)", "employer", [430, 132, 560, 149], [430, 132, 560, 149], [433, 145], 8.0, p6Shift);
        addScaledField("p6_branch_office", p6, "ESIC Form-1", "Branch Office (Sec A)", "employer", [105, 323, 188, 340], [105, 323, 188, 340], [107, 336], 8.0, p6Shift);
        addScaledField("p6_dispensary", p6, "ESIC Form-1", "Dispensary (Sec A)", "employer", [242, 323, 316, 340], [242, 323, 316, 340], [244, 336], 8.0, p6Shift);
        addScaledField("p6_fam2_name", p6, "ESIC Family Particulars", "Family Member 2 Name (e.g. Mother)", "optional", [60, 568, 170, 588], [62, 570, 168, 586], [64, 582], 8.0, p6Shift);
      }

      // =====================================================================
      // PAGE 7: ESIC Branch Office Use & Family Continuation Table
      // =====================================================================
      const p7 = pg(7);
      if (p7) {
        const p7Shift = this.getPageAnchorShift(p7, [
          [["1. Date of Allotment", "Date of Allotment"], 44, 444],
          [["For Branch Office Use"], 44, 410],
        ]);
        const p7OfficeRows = [
          ["p7_ins_date", "1. Date of Allotment of Ins. No.", [306, 440, 563, 463], [310, 456]],
          ["p7_tic_date", "2. Date of Issue of T.I.C.", [306, 466, 563, 489], [310, 482]],
          ["p7_dispensary", "3. Name / No. of Dispensary", [306, 492, 563, 515], [310, 508]],
          ["p7_reciprocal", "4. Reciprocal Medical Arrangements", [306, 518, 563, 551], [310, 536]],
        ];
        for (const [fid, lbl, rect, pt] of p7OfficeRows) {
          addScaledField(fid, p7, "ESIC Branch Office Use", lbl, "employer", rect, rect, pt, 8.0, p7Shift);
        }

        const p7RowYs = [
          [697, 712],
          [713, 729],
          [730, 745],
          [746, 762],
          [763, 778],
        ];
        p7RowYs.forEach(([ry0, ry1], idx) => {
          const rNum = idx + 1;
          const cells = [
            ["sno", `Row ${rNum} Sl. No.`, [43, ry0, 67, ry1], [47, ry1 - 3]],
            ["name", `Row ${rNum} Name`, [69, ry0, 172, ry1], [72, ry1 - 3]],
            ["dob", `Row ${rNum} DOB / Age`, [173, ry0, 277, ry1], [176, ry1 - 3]],
            ["rel", `Row ${rNum} Relationship`, [278, ry0, 372, ry1], [281, ry1 - 3]],
            ["yes", `Row ${rNum} Residing (Yes)`, [373, ry0, 407, ry1], [380, ry1 - 3]],
            ["no", `Row ${rNum} Residing (No)`, [408, ry0, 442, ry1], [415, ry1 - 3]],
            ["town", `Row ${rNum} Town`, [443, ry0, 502, ry1], [446, ry1 - 3]],
            ["state", `Row ${rNum} State`, [503, ry0, 565, ry1], [506, ry1 - 3]],
          ];
          for (const [ckey, clbl, crect, cpt] of cells) {
            addScaledField(`p7_fam${rNum}_${ckey}`, p7, "ESIC Family Table (Page 7)", clbl, "optional", crect, crect, cpt, 7.5, p7Shift);
          }
        });
      }

      // =====================================================================
      // PAGES 8 & 9: EPF / EPS Form 2
      // =====================================================================
      const p8 = pg(8);
      if (p8) {
        let o = this.rightOf(p8, ["1. Name (in Block Letters)"], { width: 220, height: 15, dx: 30, fallback: [180, 128, 400, 143] });
        o.pt = [o.pt[0], o.pt[1] - 7];
        addField("p8_name", p8, "EPF Form 2 (Part A)", "Name (Field 1)", "mandatory", o.val.replace(/[.…:]+/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p8, ["2. Father's/Husband's Name"], { width: 220, height: 15, dx: 30, fallback: [180, 144, 400, 159] });
        o.pt = [o.pt[0], o.pt[1] - 7];
        addField("p8_father", p8, "EPF Form 2 (Part A)", "Father's/Husband's Name (Field 2)", "mandatory", o.val.replace(/[.…:]+/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p8, ["6. Account No."], { width: 180, height: 15, dx: 40, fallback: [175, 200, 355, 215] });
        o.pt = [o.pt[0], o.pt[1] - 7];
        addField("p8_account_no", p8, "EPF Form 2 (Part A)", "EPF Account No. (Field 6)", "conditional", o.val.replace(/[.…:]+/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p8, ["8. Date of Joining"], { width: 120, height: 15, dx: 40, fallback: [170, 270, 290, 285] });
        o.pt = [o.pt[0], o.pt[1] - 7];
        addField("p8_doj", p8, "EPF Form 2 (Part A)", "Date of Joining (Field 8)", "mandatory", o.val.replace(/[.…:]+/g, "").trim(), o.rect, o.pt);

        addScaledField("p8_nom2_name", p8, "EPF Form 2 (Part A)", "EPF Nominee 2 Name (Optional)", "optional", [45, 480, 155, 510], [47, 482, 152, 505], [50, 496]);
      }

      const p9 = pg(9);
      if (p9) {
        const p9Shift = this.getPageAnchorShift(p9, [
          [["PART - B", "PART B"], 260, 50],
          [["Name and address of the nominee"], 48, 320],
        ]);
        const p9FamCols = [
          ["name", "Family Member Name", [72, 225], 76],
          ["addr", "Family Member Address", [225, 390], 229],
          ["dob", "Family Member Date of Birth", [390, 455], 394],
          ["rel", "Relationship with Member", [455, 550], 459],
        ];
        [[115, 148], [148, 185], [185, 222]].forEach(([ry0, ry1], ri) => {
          for (const [ckey, clbl, [cx0, cx1], px] of p9FamCols) {
            addScaledField(`p9_fam${ri + 1}_${ckey}`, p9, "EPF Form 2 (Part B - EPS)", `EPS Family Row ${ri + 1} ${clbl}`, "optional", [cx0, ry0, cx1, ry1], [cx0 + 2, ry0 + 2, cx1 - 2, ry1 - 2], [px, ry0 + 19], 7.5, p9Shift);
          }
        });

        let o = this.rightOf(p9, ["Date:"], { width: 110, height: 15, yMin: 430, yMax: 480, fallback: [65, 455, 175, 470] });
        addField("p9_sub_date", p9, "EPF Form 2 (Part B - EPS)", "Subscriber Date", "mandatory", o.val.replace(/[.…]+/g, "").trim(), o.rect, o.pt);

        addScaledField("p9_eps_nominee", p9, "EPF Form 2 (Part B - EPS)", "EPS Nominee (if no family)", "conditional", [45, 362, 250, 432], [48, 364, 245, 430], [52, 380], 8.0, p9Shift);
        addScaledField("p9_eps_nom_dob", p9, "EPF Form 2 (Part B - EPS)", "EPS Nominee Date of Birth", "conditional", [255, 362, 390, 432], [258, 364, 388, 430], [262, 380], 8.0, p9Shift);
        addScaledField("p9_eps_nom_rel", p9, "EPF Form 2 (Part B - EPS)", "EPS Nominee Relationship", "conditional", [395, 362, 550, 432], [398, 364, 545, 430], [402, 380], 8.0, p9Shift);

        o = this.rightOf(p9, ["Place :"], { width: 110, height: 15, yMin: 550, fallback: [75, 620, 185, 635] });
        addField("p9_emp_place", p9, "EPF Form 2 (Employer Cert)", "Employer Place", "employer", o.val.replace(/[.…:]+/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p9, ["Designation"], { width: 130, height: 15, yMin: 650, fallback: [465, 710, 560, 725] });
        addField("p9_emp_desig", p9, "EPF Form 2 (Employer Cert)", "Candidate Designation (detected)", "employer", o.val.replace(/[.…:]+/g, "").trim(), o.rect, o.pt);
      }

      // =====================================================================
      // PAGES 10 & 11: Company Nomination
      // =====================================================================
      const p10 = pg(10);
      if (p10) {
        const p10Shift = this.getPageAnchorShift(p10, [
          [["A. I,"], 44, 52],
          [["Part C", "PART C"], 44, 380],
        ]);
        let o = this.rightOf(p10, ["A. I,"], { width: 155, height: 14, fallback: [65, 52, 220, 66] });
        addField("p10_name", p10, "Company Nomination", "Candidate Name", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        const aCols = [
          ["name", "Nominee Name", [67, 165], 70],
          ["dob", "Nominee Date of Birth", [165, 220], 168],
          ["mobile", "Nominee Mobile / Email", [220, 300], 223],
          ["addr", "Nominee Address", [300, 405], 303],
          ["rel", "Nominee Relationship", [405, 475], 408],
          ["pct", "Nominee Proportion (%)", [475, 553], 478],
        ];
        [[164, 198], [198, 232]].forEach(([ry0, ry1], ri) => {
          for (const [ckey, clbl, [cx0, cx1], px] of aCols) {
            addScaledField(`p10_partA${ri + 1}_${ckey}`, p10, "Company Nomination Part A", `Part A Row ${ri + 1} ${clbl}`, ri === 0 ? "mandatory" : "optional", [cx0, ry0, cx1, ry1], [cx0 + 2, ry0 + 2, cx1 - 2, ry1 - 2], [px, ry0 + 18], 7.5, p10Shift);
          }
        });

        const cName = readScaled(p10, [75, 425, 185, 455], p10Shift);
        const cAge = readScaled(p10, [185, 425, 235, 455], p10Shift);
        const cAddr = readScaled(p10, [235, 425, 365, 455], p10Shift);
        const cRel = readScaled(p10, [365, 425, 440, 455], p10Shift);
        const cPct = readScaled(p10, [440, 425, 550, 455], p10Shift);

        const p10C = addField("p10_partC_name", p10, "Company Nomination", "Part C Contingent Nominee Name", "conditional", cName, this.scaleRect(p10, [77, 428, 183, 452], p10Shift), this.scalePt(p10, [80, 443], p10Shift));
        addField("p10_partC_age", p10, "Company Nomination", "Part C Contingent Nominee Age", "conditional", cAge, this.scaleRect(p10, [187, 428, 233, 452], p10Shift), this.scalePt(p10, [190, 443], p10Shift));
        addField("p10_partC_addr", p10, "Company Nomination", "Part C Contingent Nominee Address", "conditional", cAddr, this.scaleRect(p10, [237, 428, 363, 452], p10Shift), this.scalePt(p10, [240, 443], p10Shift));
        addField("p10_partC_rel", p10, "Company Nomination", "Part C Contingent Nominee Relationship", "conditional", cRel, this.scaleRect(p10, [367, 428, 438, 452], p10Shift), this.scalePt(p10, [370, 443], p10Shift));
        addField("p10_partC_pct", p10, "Company Nomination", "Part C Contingent Proportion (%)", "conditional", cPct, this.scaleRect(p10, [440, 428, 550, 452], p10Shift), this.scalePt(p10, [445, 443], p10Shift));
        const c2Cols = [
          ["name", "Contingent Nominee 2 Name", [75, 185], 80],
          ["age", "Contingent Nominee 2 Age", [185, 235], 190],
          ["addr", "Contingent Nominee 2 Address", [235, 365], 240],
          ["rel", "Contingent Nominee 2 Relationship", [365, 440], 370],
          ["pct", "Contingent Nominee 2 Proportion (%)", [440, 553], 445],
        ];
        for (const [ckey, clbl, [cx0, cx1], px] of c2Cols) {
          addScaledField(`p10_partC2_${ckey}`, p10, "Company Nomination", `Part C ${clbl}`, "optional", [cx0, 462, cx1, 496], [cx0 + 2, 464, cx1 - 2, 494], [px, 480], 7.5, p10Shift);
        }
        if (cPct && !cName) {
          p10C.status = "error";
          p10C.issue_message = `Proportion '${cPct}%' filled in Part C, but Contingent Nominee details are blank`;
        }
      }

      const p11 = pg(11);
      if (p11) {
        let o = this.rightOf(p11, ["Name of Employee"], { width: 180, height: 15, yMin: 580, fallback: [140, 645, 320, 660] });
        addField("p11_name", p11, "Company Nomination", "Name of Employee", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p11, ["Place:"], { width: 140, height: 15, yMin: 620, fallback: [75, 680, 215, 695] });
        addField("p11_place", p11, "Company Nomination", "Place", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p11, ["Date:"], { width: 120, height: 15, yMin: 640, fallback: [75, 698, 195, 713] });
        addField("p11_date", p11, "Company Nomination", "Date", "mandatory", o.val, o.rect, o.pt);
      }

      // =====================================================================
      // PAGES 12-15: NDA & Undertaking
      // =====================================================================
      const p12 = pg(12);
      if (p12) {
        let o = this.rightOf(p12, ["I,"], { width: 175, height: 14, yMin: 100, yMax: 165, fallback: [55, 130, 230, 144] });
        addField("p12_name", p12, "NDA Agreement", "Candidate Name (Page 12)", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p12, ["S/o"], { width: 175, height: 14, yMin: 100, yMax: 165, fallback: [260, 130, 435, 144] });
        addField("p12_father", p12, "NDA Agreement", "Father's Name (Page 12)", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);
      }

      const p14 = pg(14);
      if (p14) {
        let o = this.rightOf(p14, ["Name:"], { width: 180, height: 14, yMin: 490, fallback: [300, 520, 480, 534] });
        addField("p14_name", p14, "NDA Agreement", "Signatory Name (Page 14)", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);
      }

      const p15 = pg(15);
      if (p15) {
        let o = this.rightOf(p15, ["I,"], { width: 170, height: 14, yMin: 70, yMax: 135, fallback: [55, 100, 225, 114] });
        addField("p15_name_top", p15, "Undertaking & Integrity Pledge", "Candidate Name (Top)", "mandatory", o.val.replace(/\backnowledge\b|_/gi, "").trim(), o.rect, o.pt);

        o = this.rightOf(p15, ["Name :"], { width: 150, height: 15, yMin: 580, fallback: [80, 622, 230, 637] });
        addField("p15_name_bot", p15, "Undertaking & Integrity Pledge", "Candidate Name (Bottom)", "mandatory", o.val.replace(/Signature:?|_/gi, "").trim(), o.rect, o.pt);

        o = this.rightOf(p15, ["Date:"], { width: 120, height: 15, yMin: 600, fallback: [75, 645, 195, 660] });
        addField("p15_date", p15, "Undertaking & Integrity Pledge", "Date", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p15, ["Place:"], { width: 140, height: 15, yMin: 620, fallback: [75, 662, 215, 677] });
        addField("p15_place", p15, "Undertaking & Integrity Pledge", "Place", "mandatory", o.val, o.rect, o.pt);
      }

      // =====================================================================
      // PAGES 16-18: Gratuity Form 'F'
      // =====================================================================
      const p16 = pg(16);
      if (p16) {
        let o = this.rightOf(p16, ["Shri/Shrimati/Kumari"], { width: 200, height: 14, yMin: 110, yMax: 170, fallback: [155, 130, 355, 144] });
        addField("p16_name", p16, "Gratuity Form 'F'", "Employee Name (Top)", "mandatory", o.val.replace(/[.…]+/g, "").trim(), o.rect, o.pt);

        addScaledField("p16_nom_name", p16, "Gratuity Form 'F'", "Gratuity Nominee Name & Address", "mandatory", [56, 398, 250, 430], [56, 399, 248, 429], [58, 414], 7.5);
        addScaledField("p16_nom_rel", p16, "Gratuity Form 'F'", "Gratuity Nominee Relationship", "mandatory", [252, 398, 330, 430], [254, 399, 328, 429], [257, 414]);
        addScaledField("p16_nom_age", p16, "Gratuity Form 'F'", "Gratuity Nominee Age", "mandatory", [332, 398, 390, 430], [334, 399, 388, 429], [337, 414]);
        addScaledField("p16_nom_pct", p16, "Gratuity Form 'F'", "Gratuity Proportion (%)", "mandatory", [392, 398, 550, 430], [394, 399, 545, 429], [398, 414]);
        addScaledField("p16_nom2_name", p16, "Gratuity Form 'F'", "Gratuity Nominee 2 (Optional)", "optional", [56, 432, 250, 464], [56, 433, 248, 462], [58, 448], 7.5);
      }

      const p17 = pg(17);
      if (p17) {
        const p17Shift = this.getPageAnchorShift(p17, [
          [["5. Department/Branch/Section"], 42, 109],
          [["Declaration by witnesses"], 244, 366],
        ]);
        let o = this.rightOf(p17, ["5. Department/Branch/Section where employed."], { width: 180, height: 15, fallback: [260, 75, 440, 90] });
        addField("p17_dept", p17, "Gratuity Form 'F' (Page 2)", "Department / Branch / Section", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["6. Post held with Ticket or Serial No., if any."], { width: 180, height: 15, fallback: [260, 95, 440, 110] });
        addField("p17_post", p17, "Gratuity Form 'F' (Page 2)", "Post Held", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["Village/City:"], { width: 250, height: 14, fallback: [115, 190, 365, 204] });
        addField("p17_village", p17, "Gratuity Form 'F' (Page 2)", "Village / City", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p17, ["Thana:"], { width: 250, height: 14, fallback: [115, 210, 365, 224] });
        addField("p17_thana", p17, "Gratuity Form 'F' (Page 2)", "Thana", "conditional", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p17, ["Sub-division:"], { width: 250, height: 14, fallback: [125, 230, 375, 244] });
        addField("p17_subdiv", p17, "Gratuity Form 'F' (Page 2)", "Sub-division", "conditional", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p17, ["Post Office:"], { width: 250, height: 14, fallback: [120, 250, 370, 264] });
        addField("p17_po", p17, "Gratuity Form 'F' (Page 2)", "Post Office", "conditional", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p17, ["District:"], { width: 250, height: 14, fallback: [110, 270, 360, 284] });
        addField("p17_district", p17, "Gratuity Form 'F' (Page 2)", "District", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p17, ["State:"], { width: 250, height: 14, yMin: 270, yMax: 320, fallback: [105, 290, 355, 304] });
        addField("p17_state", p17, "Gratuity Form 'F' (Page 2)", "State", "mandatory", o.val.replace(/_/g, "").trim(), o.rect, o.pt);

        o = this.rightOf(p17, ["Place"], { width: 130, height: 14, occurrence: 0, yMin: 310, yMax: 355, fallback: [75, 320, 205, 334] });
        addField("p17_place", p17, "Gratuity Form 'F' (Page 2)", "Employee Place", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["Date"], { width: 130, height: 14, occurrence: 0, yMin: 325, yMax: 370, fallback: [75, 338, 205, 352] });
        addField("p17_date", p17, "Gratuity Form 'F' (Page 2)", "Employee Date", "mandatory", o.val, o.rect, o.pt);

        const p17Text = norm(this.fullTextByPage[p17] || "").toUpperCase();
        const hasP17Sig = p17Text.includes("SIGNED WITH AADHAAR");
        fields.push({
          id: "p17_signature",
          page: p17,
          template_page: 17,
          section: "Gratuity Form 'F' (Page 2)",
          label: "Employee Signature / eSign",
          category: "mandatory",
          current_value: hasP17Sig ? "Signed" : "",
          status: hasP17Sig ? "filled" : "missing",
          issue_message: hasP17Sig ? "" : "Page 17 is missing Employee Signature / eSign",
          suggested_value: "",
          insert_point: this.scalePt(p17, [420, 345], p17Shift),
          rect: this.scaleRect(p17, [400, 320, 545, 355], p17Shift),
          replace_existing: false,
          font_size: 8.0,
        });

        const wit1Val = readScaled(p17, [56, 422, 298, 456], p17Shift).replace(/^[12]\.\s*/, "").trim();
        addField("p17_witness1", p17, "Gratuity Form 'F' (Page 2)", "Witness 1 Name, Address & Signature", "mandatory", wit1Val, this.scaleRect(p17, [56, 423, 296, 455], p17Shift), this.scalePt(p17, [58, 439], p17Shift));
        const wit2Val = readScaled(p17, [56, 458, 298, 492], p17Shift).replace(/^[12]\.\s*/, "").replace(/^Place\s+Date$/i, "").trim();
        addField("p17_witness2", p17, "Gratuity Form 'F' (Page 2)", "Witness 2 Name, Address & Signature", "mandatory", wit2Val, this.scaleRect(p17, [56, 459, 296, 491], p17Shift), this.scalePt(p17, [58, 475], p17Shift));

        o = this.rightOf(p17, ["Place"], { width: 130, height: 14, occurrence: 0, yMin: 475, yMax: 515, fallback: [75, 485, 205, 499] });
        addField("p17_wit_place", p17, "Gratuity Form 'F' (Page 2)", "Witness Place", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["Date"], { width: 130, height: 14, occurrence: 0, yMin: 490, yMax: 530, fallback: [75, 502, 205, 516] });
        addField("p17_wit_date", p17, "Gratuity Form 'F' (Page 2)", "Witness Date", "mandatory", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["Employer's Reference No., if any."], { width: 180, height: 15, fallback: [200, 570, 380, 585] });
        addField("p17_emp_ref", p17, "Gratuity Form 'F' (Employer)", "Employer Reference No.", "employer", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["Designation."], { width: 140, height: 15, yMin: 600, fallback: [460, 625, 560, 640] });
        addField("p17_emp_desig", p17, "Gratuity Form 'F' (Employer)", "Authorised Officer Designation", "employer", o.val, o.rect, o.pt);

        o = this.rightOf(p17, ["Date"], { width: 120, height: 15, occurrence: 0, yMin: 620, yMax: 670, fallback: [75, 640, 195, 655] });
        addField("p17_emp_date", p17, "Gratuity Form 'F' (Employer)", "Employer Certificate Date", "employer", o.val, o.rect, o.pt);
      }

      const p18 = pg(18);
      if (p18) {
        let o = this.rightOf(p18, ["Date"], { width: 120, height: 15, yMin: 110, yMax: 160, fallback: [75, 130, 195, 145] });
        addField("p18_date", p18, "Gratuity Form 'F' (Ack)", "Acknowledgement Date", "mandatory", o.val, o.rect, o.pt);
      }

      // =====================================================================
      // MASTER PROFILE & CROSS-PAGE VALIDATION + AUTO-FILL
      // =====================================================================
      const printedText = /(will join my duties|start providing services|pin code|telephone|e-mail|day month year|marital status|name & address of the employer|ardom towergen|particulars given by me|place date)/i;
      const cleanMaster = (v) => {
        const val = norm(v || "");
        return !val || printedText.test(val) ? "" : val;
      };
      const master = {
        name: cleanMaster(raw.p1_name) || cleanMaster(raw.p5_name) || cleanMaster(raw.p5_sig_name) || cleanMaster(raw.p6_name) || cleanMaster(raw.p6_tic_name) || cleanMaster(raw.p8_name) || cleanMaster(raw.p10_name) || cleanMaster(raw.p11_name) || cleanMaster(raw.p12_name) || cleanMaster(raw.p14_name) || cleanMaster(raw.p15_name_top) || cleanMaster(raw.p15_name_bot) || cleanMaster(raw.p16_name) || "",
        father_name: cleanMaster(raw.p1_father_name) || cleanMaster(raw.p6_father) || cleanMaster(raw.p8_father) || cleanMaster(raw.p12_father) ||
          (/^father$/i.test(raw.p6_nom_rel || "") ? cleanMaster(raw.p6_nom_name) : "") ||
          (/^father$/i.test(raw.p1_curr_rel || "") ? cleanMaster(raw.p1_curr_contact) : "") ||
          (/^father$/i.test(raw.p1_perm_rel || "") ? cleanMaster(raw.p1_perm_contact) : "") || "",
        mother_name: raw.p1_mother_name || (/^mother$/i.test(raw.p6_nom_rel || "") ? cleanMaster(raw.p6_nom_name) : "") || "",
        dob: cleanMaster(raw.p1_dob) || cleanMaster(raw.p6_dob) || "",
        email: raw.p1_email || (/@/.test(raw.p6_ip_email || "") ? raw.p6_ip_email : "") || "",
        mobile: raw.p1_mobile || raw.p5_mobile || (/^[+\d][\d\s-]{7,}$/.test(raw.p6_ip_email || "") ? raw.p6_ip_email : "") || "",
        pan: raw.p1_pan || "",
        curr_addr: cleanMaster(raw.p1_curr_addr) || cleanMaster(raw.p5_addr) || cleanMaster(raw.p6_pres_addr) || cleanMaster(raw.p6_nom_addr) || "",
        curr_city: raw.p1_curr_city || "",
        curr_state: raw.p1_curr_state || "",
        curr_pin: raw.p1_curr_pin || "",
        perm_addr: cleanMaster(raw.p1_perm_addr) || cleanMaster(raw.p6_perm_addr) || "",
        perm_city: raw.p1_perm_city || "",
        perm_state: raw.p1_perm_state || "",
        perm_pin: raw.p1_perm_pin || "",
        doj: cleanMaster(raw.p5_doj) || cleanMaster(raw.p6_doj) || cleanMaster(raw.p8_doj) || "",
        sign_date: raw.p4_date || raw.p5_date_top || raw.p9_sub_date || raw.p11_date || raw.p15_date || raw.p17_date || raw.p17_wit_date || "",
        bank_ac: raw.p5_bank_ac || "",
        ifsc: raw.p5_ifsc || "",
        bank_name: raw.p5_bank_name || "",
        designation: raw.p9_emp_desig || "",
        father_dob: raw.p2_fam1_dob || "",
        father_age: p2 ? readScaled(p2, [282, 102, 315, 124]) : "",
        mother_dob: raw.p2_fam2_dob || "",
        mother_age: p2 ? (readScaled(p2, [282, 123, 315, 140]) || readScaled(p2, [282, 140, 315, 162])) : "",
      };

      if (!master.sign_date && p4) {
        const mEsign = (this.fullTextByPage[p4] || "").match(/(\d{2}\/\d{2}\/\d{4})@/);
        if (mEsign) master.sign_date = mEsign[1].replace(/\//g, "-");
      }

      const fmap = Object.fromEntries(fields.map((f) => [f.id, f]));

      // 1. Reversed relationship check
      for (const [relId, contactVal] of [
        ["p1_curr_rel", raw.p1_curr_contact || ""],
        ["p1_perm_rel", raw.p1_perm_contact || ""],
        ["p6_nom_rel", raw.p6_nom_name || ""],
      ]) {
        const fr = fmap[relId];
        if (fr && fr.current_value.toUpperCase() === "SON" && master.father_name && similar(contactVal, master.father_name) >= 0.6) {
          fr.status = "error";
          fr.issue_message = `Reversed relationship: '${contactVal}' is Father, but 'SON' is entered`;
          fr.suggested_value = "FATHER";
          fr.replace_existing = true;
        }
      }

      // 2. Residing Since vs DOB
      const frRes = fmap.p1_residing_since;
      if (frRes && frRes.current_value && master.dob) {
        const dtRes = parseDate(frRes.current_value);
        const dtDob = parseDate(master.dob);
        if (dtRes && dtDob && dtRes < dtDob) {
          frRes.status = "error";
          frRes.issue_message = `Residing Since (${frRes.current_value}) is earlier than DOB (${master.dob})`;
          frRes.suggested_value = master.dob;
          frRes.replace_existing = true;
        }
      }

      // 3. ESIC Name typo
      const frP6Name = fmap.p6_name;
      if (frP6Name && master.name) {
        if (!frP6Name.current_value) {
          frP6Name.status = "autofillable";
          frP6Name.suggested_value = master.name;
          frP6Name.issue_message = "Auto-fillable from Page 1 Candidate Name";
        } else if (norm(frP6Name.current_value).toUpperCase() !== norm(master.name).toUpperCase()) {
          frP6Name.status = "error";
          frP6Name.issue_message = `Name mismatch/typo: '${frP6Name.current_value}' vs '${master.name}'`;
          frP6Name.suggested_value = master.name;
          frP6Name.replace_existing = true;
        }
      }

      // 4. EPF Account No == Bank Account No
      const frEpfAc = fmap.p8_account_no;
      if (frEpfAc && frEpfAc.current_value && master.bank_ac) {
        if (frEpfAc.current_value.replace(/\D/g, "") === master.bank_ac.replace(/\D/g, "")) {
          frEpfAc.status = "error";
          frEpfAc.issue_message = "Bank Account Number entered in EPF Account No. field (remove or enter PF/UAN)";
          frEpfAc.suggested_value = "NA";
          frEpfAc.replace_existing = true;
        }
      }

      // 5. Auto-fill rules
      const autofillMap = {
        p5_sig_name: [master.name, "Auto-fill from Page 1 Name"],
        p5_addr: [master.curr_addr, "Auto-fill from Page 1 Current Address"],
        p5_mobile: [master.mobile, "Auto-fill from Page 1 Mobile"],
        p6_ip_email: [master.email || master.mobile, "Auto-fill from Page 1 Email"],
        p9_sub_date: [master.sign_date, "Auto-fill Signing Date"],
        p11_date: [master.sign_date, "Auto-fill Signing Date"],
        p15_date: [master.sign_date, "Auto-fill Signing Date"],
        p17_post: [master.designation, "Auto-fill Designation from Page 9"],
        p17_state: [master.perm_state, "Auto-fill from Permanent State"],
        p17_date: [master.sign_date, "Auto-fill Signing Date"],
      };

      for (const [fid, [sug, msg]] of Object.entries(autofillMap)) {
        const fr = fmap[fid];
        if (fr && fr.status === "missing" && sug) {
          fr.status = "autofillable";
          fr.suggested_value = sug;
          fr.issue_message = msg;
        }
      }

      // 6. Generic cross-page auto-fill: if the candidate already entered the
      // same information anywhere else in the kit, suggest it for every blank
      // candidate field of that type. Employer fields are never auto-filled.
      const pickFromGroup = (ids, accept = null) => {
        const counts = new Map();
        ids.forEach((id, idx) => {
          const fr = fmap[id];
          if (!fr || fr.category === "employer") return;
          const val = norm(fr.current_value || "");
          if (!val || printedText.test(val)) return;
          if (accept && !accept(val)) return;
          const key = val.toUpperCase();
          const prev = counts.get(key);
          if (prev) prev.count += 1;
          else counts.set(key, { val, count: 1, idx, source: fr });
        });
        let best = null;
        for (const item of counts.values()) {
          if (!best || item.count > best.count || (item.count === best.count && item.idx < best.idx)) best = item;
        }
        return best;
      };
      const applyGroup = (ids, accept = null) => {
        const best = pickFromGroup(ids, accept);
        if (!best) return;
        for (const id of ids) {
          const fr = fmap[id];
          if (!fr || fr.category === "employer" || fr.status !== "missing") continue;
          if (accept && id === "p1_email" && !best.val.includes("@")) continue;
          fr.status = "autofillable";
          fr.suggested_value = best.val;
          fr.issue_message = `Auto-fill from CIS Page ${best.source.template_page || best.source.page} (${best.source.label})`;
        }
      };

      applyGroup(["p1_name", "p5_name", "p5_sig_name", "p6_name", "p6_tic_name", "p8_name", "p10_name", "p11_name", "p12_name", "p14_name", "p15_name_top", "p15_name_bot", "p16_name"]);
      applyGroup(["p1_father_name", "p6_father", "p8_father", "p12_father"]);
      applyGroup(["p1_dob", "p6_dob"]);
      applyGroup(["p1_email", "p6_ip_email"], (v) => v.includes("@"));
      applyGroup(["p1_mobile", "p5_mobile"]);
      applyGroup(["p1_curr_addr", "p5_addr", "p6_pres_addr"]);
      applyGroup(["p1_perm_addr", "p6_perm_addr"]);
      applyGroup(["p5_doj", "p6_doj", "p8_doj"]);
      applyGroup(["p4_date", "p5_date_top", "p9_sub_date", "p11_date", "p15_date", "p17_date"]);
      applyGroup(["p6_nom_rel", "p9_eps_nom_rel", "p16_nom_rel"]);
      applyGroup(["p11_place", "p15_place", "p17_place"]);
      applyGroup(["p1_spouse_name", "p9_fam3_name"]);
      applyGroup(["p2_fam1_name", "p7_fam1_name"]);
      applyGroup(["p2_fam1_dob", "p7_fam1_dob"]);
      applyGroup(["p2_fam2_name", "p7_fam2_name"]);
      applyGroup(["p2_fam2_dob", "p7_fam2_dob"]);

      // Derived candidate auto-fills from entries already present in the kit.
      const setAuto = (id, val, msg) => {
        const fr = fmap[id];
        if (fr && fr.category !== "employer" && fr.status === "missing" && norm(val || "")) {
          fr.status = "autofillable";
          fr.suggested_value = norm(val);
          fr.issue_message = msg;
        }
      };
      // Father/mother identified through nominee or contact relationship.
      if (master.father_name) {
        setAuto("p1_father_name", master.father_name, "Auto-fill Father identified elsewhere in kit");
        setAuto("p6_father", master.father_name, "Auto-fill Father identified elsewhere in kit");
        setAuto("p8_father", master.father_name, "Auto-fill Father identified elsewhere in kit");
        setAuto("p12_father", master.father_name, "Auto-fill Father identified elsewhere in kit");
        setAuto("p2_fam1_name", master.father_name, "Auto-fill Father as Family Member 1");
        setAuto("p7_fam1_name", master.father_name, "Auto-fill Father in ESIC family table");
        setAuto("p7_fam1_rel", "FATHER", "Auto-fill Relationship");
      }
      if (master.mother_name) {
        setAuto("p1_mother_name", master.mother_name, "Auto-fill Mother identified elsewhere in kit");
        setAuto("p2_fam2_name", master.mother_name, "Auto-fill Mother as Family Member 2");
        setAuto("p7_fam2_name", master.mother_name, "Auto-fill Mother in ESIC family table");
        setAuto("p7_fam2_rel", "MOTHER", "Auto-fill Relationship");
      }
      if (master.father_dob) {
        setAuto("p2_fam1_dob", master.father_dob, "Auto-fill Father DOB");
        setAuto("p7_fam1_dob", master.father_dob, "Auto-fill Father DOB/Age");
      }
      // Nominee cross-fill only when the candidate already entered a nominee.
      if (raw.p6_nom_name) {
        setAuto("p16_nom_name", master.perm_addr ? `${raw.p6_nom_name}, ${master.perm_addr}` : raw.p6_nom_name, "Auto-fill Nominee entered on CIS Page 6");
        setAuto("p9_eps_nominee", master.curr_addr ? `${raw.p6_nom_name} (${master.curr_addr})` : raw.p6_nom_name, "Auto-fill Nominee entered on CIS Page 6");
        if (/^father$/i.test(raw.p6_nom_rel || "") || (master.father_name && similar(raw.p6_nom_name, master.father_name) >= 0.6)) {
          setAuto("p16_nom_age", master.father_age, "Auto-fill Father's Age from Page 2");
          setAuto("p9_eps_nom_dob", master.father_dob, "Auto-fill Father DOB from Page 2");
        }
      }
      // Page 10 Part A (main nominee) + Part C (contingent nominee)
      if (fmap.p10_partC_name && fmap.p10_partC_name.status === "error" && !fmap.p10_partC_name.current_value) {
        fmap.p10_partC_name.status = "missing";
      }
      {
        const nomName = raw.p6_nom_name || master.father_name;
        const nomIsFather = master.father_name && similar(nomName, master.father_name) >= 0.6;
        const nomIsMother = master.mother_name && similar(nomName, master.mother_name) >= 0.6;
        const otherName = nomIsFather ? master.mother_name : master.father_name;
        const otherRel = nomIsFather ? "MOTHER" : "FATHER";
        const otherDob = nomIsFather ? master.mother_dob : master.father_dob;
        const otherAge = nomIsFather ? master.mother_age : master.father_age;
        const nomDob = nomIsFather ? master.father_dob : nomIsMother ? master.mother_dob : "";
        const nomAge = nomIsFather ? master.father_age : nomIsMother ? master.mother_age : "";
        const nomRel = raw.p6_nom_rel && !/^son$/i.test(raw.p6_nom_rel) ? raw.p6_nom_rel : nomIsFather ? "FATHER" : nomIsMother ? "MOTHER" : "";
        if (nomName) {
          setAuto("p10_partA1_name", nomName, "Auto-fill Nominee entered on CIS Page 6");
          setAuto("p10_partA1_dob", nomDob, "Auto-fill Nominee DOB from Page 2");
          setAuto("p10_partA1_mobile", master.mobile, "Auto-fill Mobile already in kit");
          setAuto("p10_partA1_addr", raw.p6_nom_addr || master.curr_addr, "Auto-fill Nominee Address already in kit");
          setAuto("p10_partA1_rel", nomRel, "Auto-fill Nominee Relationship");
          setAuto("p10_partC2_name", nomName, "Auto-fill Nominee entered on CIS Page 6");
          setAuto("p10_partC2_age", nomAge, "Auto-fill Nominee Age from Page 2");
          setAuto("p10_partC2_addr", master.perm_addr || master.curr_addr, "Auto-fill Address already in kit");
          setAuto("p10_partC2_rel", nomRel, "Auto-fill Nominee Relationship");
          setAuto("p10_partC2_pct", "100%", "Auto-fill 100% share");
        }
        if (otherName) {
          setAuto("p10_partA2_name", otherName, `Auto-fill ${otherRel} already in kit`);
          setAuto("p10_partA2_dob", otherDob, `Auto-fill ${otherRel} DOB from Page 2`);
          setAuto("p10_partA2_mobile", master.mobile, "Auto-fill Mobile already in kit");
          setAuto("p10_partA2_addr", master.perm_addr || master.curr_addr, "Auto-fill Address already in kit");
          setAuto("p10_partA2_rel", otherRel, "Auto-fill Relationship");
          setAuto("p10_partC_name", otherName, `Auto-fill Contingent Nominee (${otherRel}) already in kit`);
          setAuto("p10_partC_age", otherAge, `Auto-fill ${otherRel} Age from Page 2`);
          setAuto("p10_partC_addr", master.perm_addr || master.curr_addr, "Auto-fill Address already in kit");
          setAuto("p10_partC_rel", otherRel, "Auto-fill Relationship");
          setAuto("p10_partC_pct", "100%", "Auto-fill 100% share");
        }
      }
      // Page 9 EPS family table: father, mother, spouse (only if already in kit)
      if (master.father_name) {
        setAuto("p9_fam1_name", master.father_name, "Auto-fill Father already in kit");
        setAuto("p9_fam1_addr", master.perm_addr || master.curr_addr, "Auto-fill Address already in kit");
        setAuto("p9_fam1_dob", master.father_dob, "Auto-fill Father DOB from Page 2");
        setAuto("p9_fam1_rel", "FATHER", "Auto-fill Relationship");
      }
      if (master.mother_name) {
        setAuto("p9_fam2_name", master.mother_name, "Auto-fill Mother already in kit");
        setAuto("p9_fam2_addr", master.perm_addr || master.curr_addr, "Auto-fill Address already in kit");
        setAuto("p9_fam2_dob", master.mother_dob, "Auto-fill Mother DOB from Page 2");
        setAuto("p9_fam2_rel", "MOTHER", "Auto-fill Relationship");
      }
      if (raw.p1_spouse_name) {
        setAuto("p9_fam3_name", raw.p1_spouse_name, "Auto-fill Spouse already in kit");
        setAuto("p9_fam3_addr", master.curr_addr || master.perm_addr, "Auto-fill Address already in kit");
        setAuto("p9_fam3_rel", /female/i.test(raw.p1_gender || "") ? "HUSBAND" : "WIFE", "Auto-fill Relationship");
      }
      setAuto("p17_state", master.perm_state, "Auto-fill from Permanent State");
      setAuto("p11_place", master.curr_city, "Auto-fill Place from Current City");
      setAuto("p15_place", master.curr_city, "Auto-fill Place from Current City");
      setAuto("p17_place", master.curr_city, "Auto-fill Place from Current City");
      setAuto("p17_post", master.designation, "Auto-fill Designation already in kit");
      for (const id of ["p4_date", "p5_date_top", "p9_sub_date", "p11_date", "p15_date", "p17_date"]) {
        setAuto(id, master.sign_date, "Auto-fill Signing Date already in kit");
      }
      const stats = {
        total: fields.length,
        filled: fields.filter((f) => f.status === "filled").length,
        missing: fields.filter((f) => f.status === "missing").length,
        errors: fields.filter((f) => f.status === "error").length,
        autofillable: fields.filter((f) => f.status === "autofillable").length,
        employer: fields.filter((f) => f.status === "employer").length,
      };

      return {
        is_ardom_template: true,
        page_count: this.pageCount,
        pages: this.pagesMeta,
        master_profile: master,
        fields,
        stats,
        discrepancy_message: buildDiscrepancyMessage(master, fields),
      };
    }
  }

  function buildDiscrepancyMessage(master, fields) {
    const name = master.name || "Candidate";
    const byPage = {};
    for (const f of fields) {
      if (f.category === "employer") continue;
      if (f.status === "error" || (f.status === "missing" && f.category === "mandatory")) {
        const msg = f.issue_message || "Missing";
        const tplMatch = /^p(\d+)_/.exec(f.id || "");
        const cisPage = f.template_page || (tplMatch ? Number(tplMatch[1]) : f.page);
        if (!byPage[cisPage]) byPage[cisPage] = [];
        byPage[cisPage].push(`${f.label} (${msg})`);
      }
    }
    const pgs = Object.keys(byPage).map(Number).sort((a, b) => a - b);
    if (!pgs.length) {
      return `Hi ${name}, all mandatory fields in your Joining Kit look complete!`;
    }
    const lines = [
      `Hi ${name},`,
      "",
      "We reviewed your Joining Kit / CIS and found the following missing/incorrect items. Please update and re-submit:",
      "",
    ];
    for (const pg of pgs) {
      lines.push(`- CIS Page ${pg}: ${byPage[pg].join("; ")}`);
    }
    return lines.join("\n");
  }

  function wrapLines(text, font, fontSize, maxWidth) {
    const words = sanitizeWinAnsi(text).split(/\s+/);
    const lines = [];
    let current = "";
    for (const w of words) {
      const test = current ? `${current} ${w}` : w;
      if (font.widthOfTextAtSize(test, fontSize) <= maxWidth || !current) {
        current = test;
      } else {
        lines.push(current);
        current = w;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function detectDigitalSignatures(pdfBytes) {
    if (!pdfBytes || !pdfBytes.length) {
      return { hasSignature: false, signatureCount: 0, signers: [] };
    }
    const text = new TextDecoder("latin1").decode(pdfBytes);
    const brMatches = text.match(/\/ByteRange\s*\[\s*\d+\s+\d+\s+\d+\s+\d+\s*\]/g) || [];
    const sigDictMatches = text.match(/\/Type\s*\/Sig\b/g) || [];
    const count = Math.max(brMatches.length, sigDictMatches.length);

    const signers = [];
    const sigBlockRegex = /<<(?:(?!(?:>>)).){0,1200}\/ByteRange\s*\[[^\]]+\](?:(?!(?:>>)).){0,1200}>>/gs;
    let m;
    while ((m = sigBlockRegex.exec(text)) !== null) {
      const nameMatch = m[0].match(/\/Name\s*\(([^)]{1,100})\)/);
      if (nameMatch && nameMatch[1]) {
        const clean = norm(nameMatch[1].replace(/\\([()\\])/g, "$1"));
        if (clean && !signers.includes(clean)) signers.push(clean);
      }
    }
    return {
      hasSignature: count > 0,
      signatureCount: count,
      signers,
    };
  }

  async function imageBytesToPdfBytes(imgBytes, mimeType) {
    const { PDFDocument } = global.PDFLib;
    const doc = await PDFDocument.create();
    const isPng = String(mimeType || "").toLowerCase().includes("png");
    const img = isPng ? await doc.embedPng(imgBytes) : await doc.embedJpg(imgBytes);
    const landscape = img.width > img.height * 1.15;
    const pageW = landscape ? 842 : 595;
    const pageH = landscape ? 595 : 842;
    const margin = 24;
    const maxW = pageW - margin * 2;
    const maxH = pageH - margin * 2;
    const scale = Math.min(maxW / img.width, maxH / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const page = doc.addPage([pageW, pageH]);
    page.drawImage(img, {
      x: (pageW - drawW) / 2,
      y: (pageH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
    return await doc.save();
  }

  function dataUrlToBytesAndMime(dataUrl) {
    const str = String(dataUrl || "");
    const m = str.match(/^data:([^;]+);base64,(.+)$/i);
    if (!m) return null;
    const binStr = atob(m[2]);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return { mimeType: m[1].toLowerCase(), bytes };
  }

  function getPageBox(page) {
    const box = typeof page.getCropBox === "function" ? page.getCropBox() : page.getMediaBox();
    return {
      ox: box.x || 0,
      oy: box.y || 0,
      pageH: box.height || page.getSize().height,
    };
  }

  // Truly delete typed text blocks inside rects (top-origin coords) from page
  // content streams, so no white patch is needed. Only simple unscaled text
  // blocks (candidate/tool entries) are removed; printed template text,
  // borders and scanned background stay untouched.
  function stripTextBlocksInRects(pdfDoc, rects) {
    const removed = new Set();
    if (!rects.length) return removed;
    const { PDFName, PDFArray, PDFRawStream, decodePDFRawStream } = global.PDFLib;
    if (!decodePDFRawStream) return removed;
    const pages = pdfDoc.getPages();
    const byPage = {};
    rects.forEach((r, i) => { (byPage[r.page] = byPage[r.page] || []).push({ ...r, idx: i }); });
    for (const [pageNum, list] of Object.entries(byPage)) {
      const page = pages[Number(pageNum) - 1];
      if (!page) continue;
      const { pageH } = getPageBox(page);
      let contents = page.node.get(PDFName.of("Contents"));
      contents = pdfDoc.context.lookup(contents);
      const streams = contents instanceof PDFArray
        ? contents.asArray().map((r) => pdfDoc.context.lookup(r))
        : [contents];
      const newStreams = [];
      let changed = false;
      for (const stream of streams) {
        if (!(stream instanceof PDFRawStream)) { newStreams.push(stream); continue; }
        let text;
        try { text = new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode()); }
        catch (e) { newStreams.push(stream); continue; }
        const out = text.replace(/BT[\s\S]*?ET/g, (block) => {
          const tm = /1\s+0\s+0\s+1\s+([\d.]+)\s+([\d.]+)\s+Tm/.exec(block);
          if (!tm || !/(Tj|TJ)/.test(block)) return block;
          const x = Number(tm[1]);
          const yTop = pageH - Number(tm[2]);
          for (const r of list) {
            if (x >= r.x0 - 2 && x <= r.x1 && yTop >= r.y0 - 14 && yTop <= r.y1 + 4) {
              removed.add(r.idx); changed = true; return "";
            }
          }
          return block;
        });
        if (out !== text) newStreams.push(pdfDoc.context.flateStream(new TextEncoder().encode(out)));
        else newStreams.push(stream);
      }
      if (changed) {
        if (newStreams.length === 1) page.node.set(PDFName.of("Contents"), newStreams[0]);
        else {
          const arr = pdfDoc.context.obj([]);
          newStreams.forEach((st) => arr.push(st));
          page.node.set(PDFName.of("Contents"), arr);
        }
      }
    }
    return removed;
  }

  async function applyEditsToPdfDoc(
    pdfDoc,
    fieldEdits,
    manualAnnotations,
    whiteouts = [],
    textStyle = "match",
    imageStamps = []
  ) {
    const { StandardFonts, rgb } = global.PDFLib;
    const isBlue = textStyle === "blue";
    const font = await pdfDoc.embedFont(isBlue ? StandardFonts.Helvetica : StandardFonts.TimesRoman);
    const pages = pdfDoc.getPages();
    const inkColor = isBlue ? rgb(0.05, 0.15, 0.45) : rgb(0, 0, 0);
    const white = rgb(0.985, 0.985, 0.98);
    // Clean replace: delete old typed text first; white patch only as fallback.
    const eraseRects = [];
    const woRectIdx = new Map(), editRectIdx = new Map(), annRectIdx = new Map();
    (whiteouts || []).forEach((wo) => {
      woRectIdx.set(wo, eraseRects.length);
      eraseRects.push({ page: parseInt(wo.page, 10), x0: Math.min(wo.x0, wo.x1), y0: Math.min(wo.y0, wo.y1), x1: Math.max(wo.x0, wo.x1), y1: Math.max(wo.y0, wo.y1) });
    });
    (fieldEdits || []).forEach((edit) => {
      if ((edit.replace_existing || edit.erase) && edit.rect && edit.rect.length === 4) {
        editRectIdx.set(edit, eraseRects.length);
        eraseRects.push({ page: parseInt(edit.page, 10), x0: edit.rect[0], y0: edit.rect[1], x1: edit.rect[2], y1: edit.rect[3] });
      }
    });
    (manualAnnotations || []).forEach((ann) => {
      if (ann.maskBackground) {
        const w = ann.wrapWidth >= 40 ? ann.wrapWidth : Math.max(60, (ann.text || "").length * (ann.fontSize || 8) * 0.55);
        annRectIdx.set(ann, eraseRects.length);
        eraseRects.push({ page: parseInt(ann.page, 10), x0: Number(ann.x || 50) - 2, y0: Number(ann.y || 50) - (ann.fontSize || 8) - 2, x1: Number(ann.x || 50) + w, y1: Number(ann.y || 50) + 30 });
      }
    });
    const strippedRects = stripTextBlocksInRects(pdfDoc, eraseRects);

    for (const wo of whiteouts) {
      const pageNum = parseInt(wo.page, 10);
      if (pageNum < 1 || pageNum > pages.length) continue;
      const page = pages[pageNum - 1];
      const { ox, oy, pageH } = getPageBox(page);
      const x0 = Number(wo.x0 || 0);
      const y0 = Number(wo.y0 || 0);
      const x1 = Number(wo.x1 || 0);
      const y1 = Number(wo.y1 || 0);
      if (strippedRects.has(woRectIdx.get(wo))) continue;
      page.drawRectangle({
        x: ox + Math.min(x0, x1),
        y: oy + pageH - Math.max(y0, y1),
        width: Math.max(4, Math.abs(x1 - x0)),
        height: Math.max(4, Math.abs(y1 - y0)),
        color: white,
      });
    }

    for (const edit of fieldEdits) {
      const pageNum = parseInt(edit.page, 10);
      const val = sanitizeWinAnsi((edit.value || "").trim());
      if (pageNum < 1 || pageNum > pages.length) continue;
      const page = pages[pageNum - 1];
      const { ox, oy, pageH } = getPageBox(page);
      const rect = edit.rect;
      const pt = edit.insert_point;
      const fontSize = Number(edit.font_size || 8.0);

      if ((edit.replace_existing || edit.erase) && rect && rect.length === 4 && !strippedRects.has(editRectIdx.get(edit))) {
        const [x0, y0, x1, y1] = rect;
        page.drawRectangle({
          x: ox + x0,
          y: oy + pageH - y1,
          width: Math.max(4, x1 - x0),
          height: Math.max(4, y1 - y0),
          color: white,
        });
      }

      if (edit.erase) continue;

      if (val && pt && pt.length === 2) {
        const useMovedWrap = Boolean(edit.custom_moved);
        const rectH = rect && rect.length === 4 ? rect[3] - rect[1] : 0;
        if (rect && rect.length === 4 && val.length > 26 && rectH >= 28 && !useMovedWrap) {
          const [x0, y0, x1] = rect;
          const wrapSize = Math.max(6.5, fontSize - 1.0);
          const lines = wrapLines(val, font, wrapSize, Math.max(40, x1 - x0 - 4));
          const baseY = pt && pt.length === 2 ? Number(pt[1]) : y0 + wrapSize + 2;
          lines.forEach((ln, idx) => {
            page.drawText(ln, {
              x: ox + (pt && pt.length === 2 ? Number(pt[0]) : x0 + 2),
              y: oy + pageH - (baseY + idx * (wrapSize * 1.2)),
              size: wrapSize,
              font,
              color: inkColor,
            });
          });
        } else if (useMovedWrap && val.length > 26 && rect && rect.length === 4) {
          const wrapSize = Math.max(6.5, fontSize - 1.0);
          const boxW = Math.max(80, rect[2] - rect[0] - 4);
          const lines = wrapLines(val, font, wrapSize, boxW);
          lines.forEach((ln, idx) => {
            page.drawText(ln, {
              x: ox + Number(pt[0]),
              y: oy + pageH - (Number(pt[1]) + idx * (wrapSize * 1.2)),
              size: wrapSize,
              font,
              color: inkColor,
            });
          });
        } else {
          let fitSize = fontSize;
          if (rect && rect.length === 4) {
            const availW = Math.max(30, rect[2] - Number(pt[0]) - 2);
            const textW = font.widthOfTextAtSize(val, fontSize);
            if (textW > availW) fitSize = Math.max(6.0, fontSize * availW / textW);
          }
          page.drawText(val, {
            x: ox + Number(pt[0]),
            y: oy + pageH - Number(pt[1]),
            size: fitSize,
            font,
            color: inkColor,
          });
        }
      }
    }

    for (const ann of manualAnnotations) {
      const pageNum = parseInt(ann.page, 10);
      const rawText = sanitizeWinAnsi((ann.text || "").trim());
      if (!rawText || pageNum < 1 || pageNum > pages.length) continue;
      const page = pages[pageNum - 1];
      const { ox, oy, pageH } = getPageBox(page);
      const x = Number(ann.x || 50);
      const y = Number(ann.y || 50);
      const fontSize = Number(ann.fontSize || 8.0);
      let lines = rawText.split(/\r?\n/);
      const wrapWidth = Number(ann.wrapWidth || 0);
      if (wrapWidth >= 40) {
        const wrapped = [];
        for (const para of lines) {
          let cur = "";
          for (const word of para.split(/\s+/).filter(Boolean)) {
            const trial = cur ? cur + " " + word : word;
            if (cur && font.widthOfTextAtSize(trial, fontSize) > wrapWidth) { wrapped.push(cur); cur = word; }
            else cur = trial;
            while (font.widthOfTextAtSize(cur, fontSize) > wrapWidth && cur.length > 1) {
              let cut = cur.length - 1;
              while (cut > 1 && font.widthOfTextAtSize(cur.slice(0, cut), fontSize) > wrapWidth) cut--;
              wrapped.push(cur.slice(0, cut)); cur = cur.slice(cut);
            }
          }
          wrapped.push(cur);
        }
        lines = wrapped;
      }
      const lineH = fontSize * 1.25;

      if (ann.maskBackground && !strippedRects.has(annRectIdx.get(ann))) {
        const maxChars = Math.max(...lines.map((l) => l.length));
        const w = wrapWidth >= 40 ? wrapWidth + 4 : Math.max(60, maxChars * fontSize * 0.55);
        const h = lines.length * lineH + 4;
        page.drawRectangle({
          x: ox + x - 2,
          y: oy + pageH - (y - fontSize + h),
          width: w,
          height: h,
          color: white,
        });
      }

      lines.forEach((ln, idx) => {
        page.drawText(ln, {
          x: ox + x,
          y: oy + pageH - (y + idx * lineH),
          size: fontSize,
          font,
          color: inkColor,
        });
      });
    }

    for (const stamp of imageStamps || []) {
      const pageNum = parseInt(stamp.page, 10);
      if (pageNum < 1 || pageNum > pages.length) continue;
      const decoded = dataUrlToBytesAndMime(stamp.dataUrl);
      if (!decoded) continue;
      const page = pages[pageNum - 1];
      const { ox, oy, pageH } = getPageBox(page);
      const x = Number(stamp.x || 50);
      const y = Number(stamp.y || 50);
      const w = Math.max(12, Number(stamp.width || 90));
      const h = Math.max(12, Number(stamp.height || 110));

      if (stamp.maskBackground !== false) {
        page.drawRectangle({
          x: ox + x,
          y: oy + pageH - y - h,
          width: w,
          height: h,
          color: white,
        });
      }

      const embedded = decoded.mimeType.includes("png")
        ? await pdfDoc.embedPng(decoded.bytes)
        : await pdfDoc.embedJpg(decoded.bytes);
      page.drawImage(embedded, {
        x: ox + x,
        y: oy + pageH - y - h,
        width: w,
        height: h,
      });
    }
  }

  async function _inflateDeflateBytes(compressedBytes) {
    if (typeof DecompressionStream === "undefined") return null;
    try {
      const ds = new DecompressionStream("deflate");
      const writer = ds.writable.getWriter();
      writer.write(compressedBytes);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(buf);
    } catch (_) {
      return null;
    }
  }

  async function _recompressJpegOrPixelsToJpeg(imgSource, maxDim, quality) {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    let srcW, srcH;
    if (imgSource.kind === "jpeg") {
      const blob = new Blob([imgSource.bytes], { type: "image/jpeg" });
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = url;
        });
        srcW = img.naturalWidth || img.width;
        srcH = img.naturalHeight || img.height;
        const scale = Math.min(1, maxDim / Math.max(1, srcW, srcH));
        canvas.width = Math.max(1, Math.round(srcW * scale));
        canvas.height = Math.max(1, Math.round(srcH * scale));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      } finally {
        URL.revokeObjectURL(url);
      }
    } else {
      srcW = imgSource.width;
      srcH = imgSource.height;
      const tmp = document.createElement("canvas");
      tmp.width = srcW;
      tmp.height = srcH;
      const tctx = tmp.getContext("2d");
      const imgData = tctx.createImageData(srcW, srcH);
      const dst = imgData.data;
      const src = imgSource.pixels;
      if (imgSource.channels === 3) {
        for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
          dst[j] = src[i];
          dst[j + 1] = src[i + 1];
          dst[j + 2] = src[i + 2];
          dst[j + 3] = 255;
        }
      } else {
        for (let i = 0, j = 0; i < src.length; i++, j += 4) {
          const g = src[i];
          dst[j] = g;
          dst[j + 1] = g;
          dst[j + 2] = g;
          dst[j + 3] = 255;
        }
      }
      tctx.putImageData(imgData, 0, 0);
      const scale = Math.min(1, maxDim / Math.max(1, srcW, srcH));
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
    }

    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    const decoded = dataUrlToBytesAndMime(dataUrl);
    if (!decoded) return null;
    return { bytes: decoded.bytes, width: canvas.width, height: canvas.height };
  }

  async function compressEmbeddedImagesInPdfDoc(pdfDoc, maxDim = 1500, quality = 0.76, onProgress = null) {
    if (typeof document === "undefined") return 0;
    const { PDFName, PDFRawStream, PDFArray } = global.PDFLib;
    const objs = pdfDoc.context.enumerateIndirectObjects();
    let changed = 0;

    for (let idx = 0; idx < objs.length; idx++) {
      const [ref, obj] = objs[idx];
      if (!obj || typeof obj.getContents !== "function" || !obj.dict) continue;
      if (obj.dict.get(PDFName.of("Subtype")) !== PDFName.of("Image")) continue;
      if (obj.dict.get(PDFName.of("ImageMask")) || obj.dict.get(PDFName.of("SMask")) || obj.dict.get(PDFName.of("Mask"))) {
        continue;
      }

      const wObj = obj.dict.get(PDFName.of("Width"));
      const hObj = obj.dict.get(PDFName.of("Height"));
      const width = wObj && typeof wObj.asNumber === "function" ? wObj.asNumber() : 0;
      const height = hObj && typeof hObj.asNumber === "function" ? hObj.asNumber() : 0;
      const rawBytes = obj.contents || obj.getContents();
      if (!width || !height || !rawBytes || (width * height < 120000 && rawBytes.length < 60000)) {
        continue;
      }

      let filter = obj.dict.get(PDFName.of("Filter"));
      if (filter instanceof PDFArray && filter.size() === 1) {
        filter = filter.get(0);
      }

      let recompressed = null;
      try {
        if (filter === PDFName.of("DCTDecode")) {
          if (onProgress) onProgress(`Optimizing embedded photo ${changed + 1}...`);
          recompressed = await _recompressJpegOrPixelsToJpeg({ kind: "jpeg", bytes: rawBytes }, maxDim, quality);
        } else if (filter === PDFName.of("FlateDecode")) {
          const dp = obj.dict.get(PDFName.of("DecodeParms"));
          if (dp) continue;
          const bpcObj = obj.dict.get(PDFName.of("BitsPerComponent"));
          const bpc = bpcObj && typeof bpcObj.asNumber === "function" ? bpcObj.asNumber() : 8;
          if (bpc !== 8) continue;
          const cs = obj.dict.get(PDFName.of("ColorSpace"));
          let channels = 0;
          if (cs === PDFName.of("DeviceRGB")) channels = 3;
          else if (cs === PDFName.of("DeviceGray")) channels = 1;
          if (!channels) continue;

          const pixels = await _inflateDeflateBytes(rawBytes);
          if (!pixels || pixels.length !== width * height * channels) continue;
          if (onProgress) onProgress(`Optimizing embedded scan ${changed + 1}...`);
          recompressed = await _recompressJpegOrPixelsToJpeg(
            { kind: "pixels", pixels, width, height, channels },
            maxDim,
            quality
          );
        }
      } catch (_) {
        recompressed = null;
      }

      if (recompressed && recompressed.bytes.length < rawBytes.length * 0.92) {
        const newDict = pdfDoc.context.obj({
          Type: PDFName.of("XObject"),
          Subtype: PDFName.of("Image"),
          Width: recompressed.width,
          Height: recompressed.height,
          ColorSpace: PDFName.of("DeviceRGB"),
          BitsPerComponent: 8,
          Filter: PDFName.of("DCTDecode"),
          Length: recompressed.bytes.length,
        });
        pdfDoc.context.assign(ref, PDFRawStream.of(newDict, recompressed.bytes));
        changed++;
      }
    }
    return changed;
  }

  async function compressPdfBytesClient(pdfBytes, targetMb = 15.0, onProgress = null, allowRasterize = false) {
    if (!targetMb || targetMb <= 0 || !pdfBytes || !pdfBytes.length) {
      return pdfBytes;
    }
    const targetBytes = Math.max(100000, Math.floor(targetMb * 1024 * 1024 * 0.96));
    if (pdfBytes.length <= targetBytes) {
      return pdfBytes;
    }

    const { PDFDocument } = global.PDFLib;
    let best = pdfBytes;

    // Pass 1: Lossless object-stream repack (100% original quality)
    try {
      const repackedDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const repacked = await repackedDoc.save({ useObjectStreams: true });
      if (repacked.length < best.length) best = repacked;
      if (best.length <= targetBytes) return best;
    } catch (_) {
      // Continue to image-only optimization
    }

    // Pass 2: Vector-preserving embedded image compression (keeps ALL vector text crisp)
    for (const [maxDim, quality] of [[1600, 0.78], [1350, 0.65], [1100, 0.52]]) {
      try {
        const imgDoc = await PDFDocument.load(best, { ignoreEncryption: true });
        const changed = await compressEmbeddedImagesInPdfDoc(imgDoc, maxDim, quality, onProgress);
        if (changed > 0) {
          const candidate = await imgDoc.save({ useObjectStreams: true });
          if (candidate.length < best.length) best = candidate;
          if (best.length <= targetBytes) return best;
        } else {
          break;
        }
      } catch (_) {
        break;
      }
    }

    if (!allowRasterize || !global.pdfjsLib || typeof document === "undefined") {
      return best;
    }

    // Pass 3 (Opt-in only): Full-page raster JPEG fallback
    const loadingTask = global.pdfjsLib.getDocument({ data: pdfBytes.slice() });
    const srcDoc = await loadingTask.promise;
    const numPages = srcDoc.numPages || 1;
    const bytesPerPage = targetBytes / numPages;

    const allPresets = [
      { scale: 1.5, quality: 0.72 },
      { scale: 1.3, quality: 0.6 },
      { scale: 1.15, quality: 0.5 },
      { scale: 1.0, quality: 0.42 },
      { scale: 0.85, quality: 0.34 },
      { scale: 0.72, quality: 0.28 },
    ];
    let startIdx = 0;
    if (bytesPerPage < 120000) startIdx = 2;
    else if (bytesPerPage < 240000) startIdx = 1;

    for (let pIdx = startIdx; pIdx < allPresets.length; pIdx++) {
      const preset = allPresets[pIdx];
      const outDoc = await PDFDocument.create();
      for (let pg = 1; pg <= numPages; pg++) {
        if (onProgress) {
          onProgress(`Raster-compressing PDF (pass ${pIdx - startIdx + 1}, page ${pg}/${numPages})...`);
        }
        const page = await srcDoc.getPage(pg);
        const vp1 = page.getViewport({ scale: 1.0 });
        const vp = page.getViewport({ scale: preset.scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const jpgDataUrl = canvas.toDataURL("image/jpeg", preset.quality);
        const decoded = dataUrlToBytesAndMime(jpgDataUrl);
        if (!decoded) continue;
        const jpgImg = await outDoc.embedJpg(decoded.bytes);
        const outPage = outDoc.addPage([vp1.width, vp1.height]);
        outPage.drawImage(jpgImg, { x: 0, y: 0, width: vp1.width, height: vp1.height });
      }
      const candidate = await outDoc.save({ useObjectStreams: true });
      if (candidate.length < best.length) best = candidate;
      if (best.length <= targetBytes) break;
    }

    return best;
  }

  function bakeSignatureWidgetsInPdfDoc(pdfDoc) {
    const {
      PDFName,
      PDFDict,
      PDFArray,
      PDFRef,
      pushGraphicsState,
      popGraphicsState,
      concatTransformationMatrix,
      drawObject,
    } = global.PDFLib;

    let bakedCount = 0;
    const pages = pdfDoc.getPages();

    for (const page of pages) {
      const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      if (!annots) continue;

      const keptRefs = [];
      let pageHasSig = false;

      for (const annotRef of annots.asArray()) {
        const annot = pdfDoc.context.lookupMaybe(annotRef, PDFDict);
        if (!annot) {
          keptRefs.push(annotRef);
          continue;
        }
        const subtype = annot.get(PDFName.of("Subtype"));
        let ft = annot.get(PDFName.of("FT"));
        if (!ft) {
          const parent = annot.lookupMaybe(PDFName.of("Parent"), PDFDict);
          if (parent) ft = parent.get(PDFName.of("FT"));
        }

        if (subtype !== PDFName.of("Widget") || ft !== PDFName.of("Sig")) {
          keptRefs.push(annotRef);
          continue;
        }

        pageHasSig = true;
        const rectArr = annot.lookupMaybe(PDFName.of("Rect"), PDFArray);
        if (!rectArr || rectArr.size() < 4) continue;
        const nums = [0, 1, 2, 3].map((idx) => {
          const n = rectArr.get(idx);
          return n && typeof n.asNumber === "function" ? n.asNumber() : 0;
        });
        const x0 = Math.min(nums[0], nums[2]);
        const y0 = Math.min(nums[1], nums[3]);
        const w = Math.abs(nums[2] - nums[0]);
        const h = Math.abs(nums[3] - nums[1]);
        if (w < 1 || h < 1) continue;

        const ap = annot.lookupMaybe(PDFName.of("AP"), PDFDict);
        if (!ap) continue;
        let nRaw = ap.get(PDFName.of("N"));
        let nObj = nRaw ? pdfDoc.context.lookup(nRaw) : null;
        if (nObj instanceof PDFDict && typeof nObj.getContents !== "function") {
          const entries = nObj.entries();
          if (entries.length > 0) {
            nRaw = entries[0][1];
            nObj = pdfDoc.context.lookup(nRaw);
          }
        }
        if (!nObj || typeof nObj.getContents !== "function" || !nObj.dict) continue;

        nObj.dict.set(PDFName.of("Type"), PDFName.of("XObject"));
        nObj.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
        const nRef = nRaw instanceof PDFRef ? nRaw : pdfDoc.context.register(nObj);

        const bboxArr = nObj.dict.lookupMaybe(PDFName.of("BBox"), PDFArray);
        const bx = bboxArr && bboxArr.size() >= 4
          ? [0, 1, 2, 3].map((i) => {
              const v = bboxArr.get(i);
              return v && typeof v.asNumber === "function" ? v.asNumber() : 0;
            })
          : [0, 0, w, h];

        const matArr = nObj.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray);
        const m = matArr && matArr.size() >= 6
          ? [0, 1, 2, 3, 4, 5].map((i) => {
              const v = matArr.get(i);
              return v && typeof v.asNumber === "function" ? v.asNumber() : (i === 0 || i === 3 ? 1 : 0);
            })
          : [1, 0, 0, 1, 0, 0];

        const corners = [
          [bx[0], bx[1]],
          [bx[2], bx[1]],
          [bx[0], bx[3]],
          [bx[2], bx[3]],
        ].map(([cx, cy]) => [m[0] * cx + m[2] * cy + m[4], m[1] * cx + m[3] * cy + m[5]]);
        const minX = Math.min(...corners.map((c) => c[0]));
        const maxX = Math.max(...corners.map((c) => c[0]));
        const minY = Math.min(...corners.map((c) => c[1]));
        const maxY = Math.max(...corners.map((c) => c[1]));
        const tbw = maxX - minX || w || 1;
        const tbh = maxY - minY || h || 1;

        const sx = w / tbw;
        const sy = h / tbh;
        const tx = x0 - minX * sx;
        const ty = y0 - minY * sy;

        // Isolate existing page graphics state before appending baked stamp
        if (!page.__wrappedForSigBake) {
          const contents = page.node.get(PDFName.of("Contents"));
          if (contents) {
            const qRef = pdfDoc.context.register(pdfDoc.context.flateStream("q\n"));
            const endQRef = pdfDoc.context.register(pdfDoc.context.flateStream("\nQ\n"));
            const arr = contents instanceof PDFArray ? contents.asArray() : [contents];
            page.node.set(PDFName.of("Contents"), pdfDoc.context.obj([qRef, ...arr, endQRef]));
          }
          page.__wrappedForSigBake = true;
        }

        let res = page.node.lookupMaybe(PDFName.of("Resources"), PDFDict);
        if (!res) {
          res = pdfDoc.context.obj({});
          page.node.set(PDFName.of("Resources"), res);
        }
        let xobjs = res.lookupMaybe(PDFName.of("XObject"), PDFDict);
        if (!xobjs) {
          xobjs = pdfDoc.context.obj({});
          res.set(PDFName.of("XObject"), xobjs);
        }
        const xobjName = PDFName.of(`__SigBake_${bakedCount}`);
        xobjs.set(xobjName, nRef);

        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(sx, 0, 0, sy, tx, ty),
          drawObject(xobjName),
          popGraphicsState()
        );
        bakedCount++;
      }

      if (pageHasSig) {
        if (keptRefs.length > 0) {
          page.node.set(PDFName.of("Annots"), pdfDoc.context.obj(keptRefs));
        } else {
          page.node.delete(PDFName.of("Annots"));
        }
      }
    }

    if (bakedCount > 0) {
      const acroForm = pdfDoc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
      if (acroForm) {
        const fields = acroForm.lookupMaybe(PDFName.of("Fields"), PDFArray);
        if (fields) {
          const keptFields = fields.asArray().filter((fRef) => {
            const fDict = pdfDoc.context.lookupMaybe(fRef, PDFDict);
            return !fDict || fDict.get(PDFName.of("FT")) !== PDFName.of("Sig");
          });
          acroForm.set(PDFName.of("Fields"), pdfDoc.context.obj(keptFields));
        }
        acroForm.delete(PDFName.of("SigFlags"));
      }
    }
    return bakedCount;
  }

  async function _assembleUpdatedPdfBytes(
    originalBytes,
    fieldEdits,
    manualAnnotations,
    whiteouts,
    textStyle,
    pagePlan,
    extraDocsMap,
    imageStamps,
    useObjectStreams = true
  ) {
    const { PDFDocument, degrees } = global.PDFLib;
    const pdfDoc = await PDFDocument.load(originalBytes, { ignoreEncryption: true });
    try {
      bakeSignatureWidgetsInPdfDoc(pdfDoc);
    } catch (_) {
      // Non-fatal if signature dictionary is malformed
    }
    await applyEditsToPdfDoc(pdfDoc, fieldEdits, manualAnnotations, whiteouts, textStyle, imageStamps);

    if (!pagePlan || !pagePlan.length) {
      return await pdfDoc.save({ useObjectStreams });
    }

    const outDoc = await PDFDocument.create();
    const loadedExtras = {};
    for (const item of pagePlan) {
      let srcDoc = pdfDoc;
      if (item.sourceId !== "original") {
        if (!loadedExtras[item.sourceId]) {
          const extra = extraDocsMap && extraDocsMap[item.sourceId];
          if (!extra || !extra.pdfBytes) continue;
          const edoc = await PDFDocument.load(extra.pdfBytes, { ignoreEncryption: true });
          try {
            bakeSignatureWidgetsInPdfDoc(edoc);
          } catch (_) {}
          loadedExtras[item.sourceId] = edoc;
        }
        srcDoc = loadedExtras[item.sourceId];
      }
      const pageIdx = parseInt(item.sourcePageIndex, 10);
      if (pageIdx < 0 || pageIdx >= srcDoc.getPageCount()) continue;
      const [copied] = await outDoc.copyPages(srcDoc, [pageIdx]);
      const rot = parseInt(item.rotation || 0, 10);
      if (rot) {
        const curDeg = copied.getRotation().angle || 0;
        copied.setRotation(degrees((curDeg + rot) % 360));
      }
      outDoc.addPage(copied);
    }

    return await outDoc.save({ useObjectStreams });
  }

  async function exportUpdatedPdfClient(
    originalBytes,
    fieldEdits,
    manualAnnotations,
    whiteouts = [],
    textStyle = "match",
    pagePlan = null,
    extraDocsMap = null,
    imageStamps = [],
    targetMb = null,
    onProgress = null,
    allowRasterize = false
  ) {
    const useStreams = Boolean(targetMb && targetMb > 0);
    let outBytes = await _assembleUpdatedPdfBytes(
      originalBytes,
      fieldEdits,
      manualAnnotations,
      whiteouts,
      textStyle,
      pagePlan,
      extraDocsMap,
      imageStamps,
      useStreams
    );

    if (!targetMb || targetMb <= 0) {
      return outBytes;
    }

    const targetBytes = Math.max(100000, Math.floor(targetMb * 1024 * 1024 * 0.96));
    if (outBytes.length <= targetBytes) {
      return outBytes;
    }

    // Pass 1 & 2: Lossless repack + vector-preserving embedded image optimization
    outBytes = await compressPdfBytesClient(outBytes, targetMb, onProgress, false);
    if (outBytes.length <= targetBytes || !allowRasterize) {
      return outBytes;
    }

    // Pass 3 (opt-in only): Compress heavy extra docs first before touching CIS pages
    if (pagePlan && pagePlan.length && extraDocsMap) {
      const usedExtraIds = [...new Set(pagePlan.filter((p) => p.sourceId !== "original").map((p) => p.sourceId))];
      const heavyIds = usedExtraIds.filter((id) => extraDocsMap[id] && extraDocsMap[id].pdfBytes && extraDocsMap[id].pdfBytes.length > 350000);
      if (heavyIds.length) {
        const compressedExtras = { ...extraDocsMap };
        const budgetPerDocMb = Math.max(0.3, (targetMb * 0.65) / heavyIds.length);
        for (const eid of heavyIds) {
          if (onProgress) onProgress(`Compressing attached doc "${extraDocsMap[eid].name}"...`);
          const cBytes = await compressPdfBytesClient(extraDocsMap[eid].pdfBytes, budgetPerDocMb, onProgress, true);
          compressedExtras[eid] = { ...extraDocsMap[eid], pdfBytes: cBytes };
        }
        const hybridBytes = await _assembleUpdatedPdfBytes(
          originalBytes,
          fieldEdits,
          manualAnnotations,
          whiteouts,
          textStyle,
          pagePlan,
          compressedExtras,
          imageStamps,
          true
        );
        if (hybridBytes.length < outBytes.length) outBytes = hybridBytes;
        if (outBytes.length <= targetBytes) return outBytes;
      }
    }

    return await compressPdfBytesClient(outBytes, targetMb, onProgress, true);
  }

  function sanitizePdfFilename(name, index) {
    let base = sanitizeWinAnsi(String(name || `Document_${index}.pdf`)).replace(/[\\/:*?"<>|]/g, "_").trim();
    if (!base.toLowerCase().endsWith(".pdf")) base += ".pdf";
    const prefix = String(index).padStart(2, "0") + "_";
    return prefix + base;
  }

  async function exportESignPortfolioClient(
    originalUntouchedBytes,
    originalFilename,
    extraDocsList,
    masterProfile = {},
    targetMb = null,
    onProgress = null
  ) {
    const { PDFDocument, PDFName, StandardFonts, rgb } = global.PDFLib;
    const portfolioDoc = await PDFDocument.create();
    const fontBold = await portfolioDoc.embedFont(StandardFonts.HelveticaBold);
    const fontReg = await portfolioDoc.embedFont(StandardFonts.Helvetica);

    const page = portfolioDoc.addPage([595, 842]);
    page.drawRectangle({ x: 0, y: 760, width: 595, height: 82, color: rgb(0.06, 0.09, 0.16) });
    page.drawText("CIS Kit - eSign-Safe Document Package (PDF Portfolio)", {
      x: 36,
      y: 802,
      size: 15,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    const candName = sanitizeWinAnsi(masterProfile.name || "Candidate");
    page.drawText(`Candidate: ${candName}   |   Generated: ${new Date().toISOString().slice(0, 10)}`, {
      x: 36,
      y: 778,
      size: 10,
      font: fontReg,
      color: rgb(0.75, 0.84, 0.98),
    });

    page.drawRectangle({
      x: 36,
      y: 660,
      width: 523,
      height: 80,
      color: rgb(0.93, 0.97, 0.94),
      borderColor: rgb(0.06, 0.72, 0.5),
      borderWidth: 1,
    });
    page.drawText("Why this file is a PDF Portfolio (eSign Preserved):", {
      x: 48,
      y: 720,
      size: 11,
      font: fontBold,
      color: rgb(0.03, 0.35, 0.2),
    });
    const infoLines = wrapLines(
      "The original signed CIS Kit is bundled inside this Portfolio completely untouched so its Aadhaar eSign / Digital Signature remains 100% VALID. Open this file in Adobe Acrobat Reader (Portfolio / Attachments panel) to view and verify the signed CIS Kit and all attached documents.",
      fontReg,
      9.5,
      498
    );
    infoLines.forEach((ln, idx) => {
      page.drawText(ln, { x: 48, y: 702 - idx * 14, size: 9.5, font: fontReg, color: rgb(0.1, 0.2, 0.15) });
    });

    page.drawText("Bundled Documents inside this Portfolio:", {
      x: 36,
      y: 632,
      size: 11.5,
      font: fontBold,
      color: rgb(0.1, 0.14, 0.22),
    });

    const origAttachName = sanitizePdfFilename(originalFilename || "CIS_Kit_Signed.pdf", 1);
    await portfolioDoc.attach(originalUntouchedBytes, origAttachName, {
      mimeType: "application/pdf",
      description: "Original eSigned CIS Kit (Untouched - eSign Preserved)",
    });

    const entries = [
      { fileName: origAttachName, role: "Original CIS Kit (Untouched, eSign Preserved)" },
    ];

    const validExtras = (extraDocsList || []).filter((d) => d && d.pdfBytes);
    const unsignedExtras = validExtras.filter((d) => !d.hasSignature && !detectDigitalSignatures(d.pdfBytes).hasSignature);
    const signedExtrasBytes = validExtras
      .filter((d) => !unsignedExtras.includes(d))
      .reduce((acc, d) => acc + d.pdfBytes.length, 0);

    let perExtraBudgetMb = null;
    if (targetMb && targetMb > 0 && unsignedExtras.length) {
      const targetBytes = Math.floor(targetMb * 1024 * 1024 * 0.94);
      const remainingBytes = Math.max(350000, targetBytes - originalUntouchedBytes.length - signedExtrasBytes - 45000);
      perExtraBudgetMb = Math.max(0.25, remainingBytes / unsignedExtras.length / (1024 * 1024));
    }

    const usedNames = new Set([origAttachName.toLowerCase()]);
    for (let i = 0; i < validExtras.length; i++) {
      const docItem = validExtras[i];
      let attachName = sanitizePdfFilename(docItem.name || `Extra_Doc_${i + 1}.pdf`, i + 2);
      while (usedNames.has(attachName.toLowerCase())) {
        attachName = attachName.replace(/\.pdf$/i, `_${i + 2}.pdf`);
      }
      usedNames.add(attachName.toLowerCase());
      const isSignedExtra = Boolean(docItem.hasSignature || detectDigitalSignatures(docItem.pdfBytes).hasSignature);
      let attachBytes = docItem.pdfBytes;
      if (!isSignedExtra && perExtraBudgetMb !== null) {
        if (onProgress) onProgress(`Compressing "${docItem.name}" for Portfolio...`);
        attachBytes = await compressPdfBytesClient(attachBytes, perExtraBudgetMb, onProgress);
      }
      await portfolioDoc.attach(attachBytes, attachName, {
        mimeType: "application/pdf",
        description: isSignedExtra
          ? `Signed Document (Untouched - eSign Preserved): ${sanitizeWinAnsi(docItem.name || attachName)}`
          : `Supporting Document: ${sanitizeWinAnsi(docItem.name || attachName)}`,
      });
      entries.push({
        fileName: attachName,
        role: isSignedExtra
          ? `Signed PDF (${docItem.pageCount || 1}p, eSign Preserved)`
          : `Attached Document (${docItem.pageCount || 1} page(s))`,
      });
    }

    let rowY = 606;
    entries.forEach((ent) => {
      if (rowY < 60) return;
      page.drawRectangle({ x: 36, y: rowY - 6, width: 523, height: 22, color: rgb(0.96, 0.97, 0.99) });
      page.drawText(ent.fileName, { x: 44, y: rowY + 1, size: 9.5, font: fontBold, color: rgb(0.08, 0.12, 0.2) });
      page.drawText(ent.role, { x: 290, y: rowY + 1, size: 9, font: fontReg, color: rgb(0.3, 0.36, 0.45) });
      rowY -= 26;
    });

    portfolioDoc.catalog.set(PDFName.of("PageMode"), PDFName.of("UseAttachments"));
    const collectionDict = portfolioDoc.context.obj({
      Type: PDFName.of("Collection"),
      View: PDFName.of("D"),
    });
    portfolioDoc.catalog.set(PDFName.of("Collection"), collectionDict);

    return await portfolioDoc.save();
  }

  global.StaticCISEngine = {
    StaticCISAnalyzer,
    buildDiscrepancyMessage,
    detectDigitalSignatures,
    imageBytesToPdfBytes,
    compressPdfBytesClient,
    exportUpdatedPdfClient,
    exportESignPortfolioClient,
  };
})(window);
