"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));

  // src/import/tokens.ts
  var emptyStats = () => ({ colors: /* @__PURE__ */ new Set(), sizes: /* @__PURE__ */ new Set(), strokes: /* @__PURE__ */ new Set(), unmatched: /* @__PURE__ */ new Set(), unmatchedNodes: [] });
  var LIBRARY = "library:";
  async function designSystems() {
    const list = [];
    const local = await figma.variables.getLocalVariablesAsync(), styles = await figma.getLocalTextStylesAsync();
    if (local.length || styles.length) list.push({ id: "file", name: "This file" });
    try {
      const names = new Set((await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).map((c) => c.libraryName));
      for (const name of [...names].sort()) list.push({ id: LIBRARY + name, name });
    } catch (e) {
    }
    return list;
  }
  var systemIds = (ids) => [...new Set((Array.isArray(ids) ? ids : [ids]).filter((id) => id === "file" || id.startsWith(LIBRARY)))].sort((a, b) => +(b === "file") - +(a === "file"));
  var nameOf = (id) => id === "file" ? "this file" : id.slice(LIBRARY.length);
  var listed = (names) => names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
  async function variablesOf(id, firstOnly = false) {
    if (id === "file") return figma.variables.getLocalVariablesAsync();
    if (!id.startsWith(LIBRARY)) return [];
    const name = id.slice(LIBRARY.length), result = [];
    for (const collection of (await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).filter((c) => c.libraryName === name)) {
      for (const v of await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collection.key)) {
        if (v.resolvedType !== "COLOR" && v.resolvedType !== "FLOAT") continue;
        try {
          result.push(await figma.variables.importVariableByKeyAsync(v.key));
        } catch (e) {
          continue;
        }
        if (firstOnly) break;
      }
    }
    return result;
  }
  async function designSystemModes(ids) {
    const names = /* @__PURE__ */ new Set(), seen = /* @__PURE__ */ new Set();
    for (const id of systemIds(ids)) {
      for (const variable of await variablesOf(id, true)) {
        if (seen.has(variable.variableCollectionId)) continue;
        seen.add(variable.variableCollectionId);
        const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
        collection == null ? void 0 : collection.modes.forEach((m) => names.add(m.name));
      }
    }
    return [...names];
  }
  async function resolve(variable, mode, depth = 0) {
    var _a, _b;
    const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
    if (!collection) return null;
    const modeId = (_b = (_a = collection.modes.find((m) => m.name === mode)) == null ? void 0 : _a.modeId) != null ? _b : collection.defaultModeId;
    const value = variable.valuesByMode[modeId];
    if (value && typeof value === "object" && "type" in value && value.type === "VARIABLE_ALIAS") {
      const target = depth < 8 ? await figma.variables.getVariableByIdAsync(value.id) : null;
      return target ? resolve(target, mode, depth + 1) : null;
    }
    return value != null ? value : null;
  }
  function oklab({ r, g, b }) {
    const lin = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    const R = lin(r), G = lin(g), B = lin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }
  var VISIBLE = 0.02;
  async function loadTokens(ids, mode) {
    const list = systemIds(ids);
    if (!list.length) return null;
    const colors = [], numbers = [], seen = /* @__PURE__ */ new Set();
    for (const [rank, id] of list.entries()) {
      for (const variable of await variablesOf(id)) {
        if (seen.has(variable.id)) continue;
        seen.add(variable.id);
        const value = await resolve(variable, mode);
        if (variable.resolvedType === "COLOR" && value && typeof value === "object" && "r" in value) colors.push({ variable, lab: oklab(value), alpha: "a" in value ? value.a : 1, scopes: variable.scopes, rank });
        else if (variable.resolvedType === "FLOAT" && typeof value === "number") numbers.push({ variable, value, scopes: variable.scopes, rank });
      }
    }
    const textStyles = list.includes("file") ? await figma.getLocalTextStylesAsync() : [];
    return { name: listed(list.map(nameOf)), mode, colors, numbers, textStyles };
  }
  var allows = (scopes, wanted) => scopes.includes("ALL_SCOPES") || scopes.some((s) => wanted.includes(s));
  function nearestColor(paint, tokens, wanted) {
    var _a, _b;
    const lab = oklab(paint.color), alpha = (_a = paint.opacity) != null ? _a : 1;
    let best = null, distance = VISIBLE;
    for (const token of tokens.colors) {
      if (best && token.rank > best.rank) break;
      if (!allows(token.scopes, wanted) || Math.abs(token.alpha - alpha) > 0.01) continue;
      const d = Math.hypot(lab[0] - token.lab[0], lab[1] - token.lab[1], lab[2] - token.lab[2]);
      if (d < distance) {
        distance = d;
        best = token;
      }
    }
    return (_b = best == null ? void 0 : best.variable) != null ? _b : null;
  }
  var hex = ({ r, g, b }) => "#" + [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  function bindPaints(paints, tokens, wanted, stats, nodeId) {
    return paints.map((paint) => {
      if (paint.type !== "SOLID") return paint;
      const variable = nearestColor(paint, tokens, wanted);
      if (!variable) {
        stats.unmatched.add(hex(paint.color));
        if (!stats.unmatchedNodes.includes(nodeId)) stats.unmatchedNodes.push(nodeId);
        return paint;
      }
      stats.colors.add(hex(paint.color));
      return figma.variables.setBoundVariableForPaint(paint, "color", variable);
    });
  }
  var exact = (tokens, value, wanted) => {
    var _a, _b;
    return (_b = (_a = tokens.numbers.find((t) => allows(t.scopes, wanted) && Math.abs(t.value - value) < 0.01)) == null ? void 0 : _a.variable) != null ? _b : null;
  };
  async function bindNode(node, tokens, stats) {
    if (node.type === "TEXT") {
      for (const segment of node.getStyledTextSegments(["fills", "fontSize", "fontName"])) {
        const style = tokens.textStyles.find((s) => s.fontName.family === segment.fontName.family && s.fontName.style === segment.fontName.style && Math.abs(s.fontSize - segment.fontSize) < 0.01);
        if (style) {
          await node.setRangeTextStyleIdAsync(segment.start, segment.end, style.id);
          stats.sizes.add(segment.fontSize);
        } else {
          const size = exact(tokens, segment.fontSize, ["FONT_SIZE"]);
          if (size) {
            node.setRangeBoundVariable(segment.start, segment.end, "fontSize", size);
            stats.sizes.add(segment.fontSize);
          }
        }
        node.setRangeFills(segment.start, segment.end, bindPaints(segment.fills, tokens, ["ALL_FILLS", "TEXT_FILL"], stats, node.id));
      }
      return;
    }
    if (node.type !== "VECTOR") return;
    if (Array.isArray(node.fills) && node.fills.length) node.fills = bindPaints(node.fills, tokens, ["ALL_FILLS", "SHAPE_FILL"], stats, node.id);
    if (node.strokes.length) {
      node.strokes = bindPaints(node.strokes, tokens, ["STROKE_COLOR"], stats, node.id);
      const weight = typeof node.strokeWeight === "number" ? exact(tokens, node.strokeWeight, ["STROKE_FLOAT"]) : null;
      if (weight) {
        node.setBoundVariable("strokeWeight", weight);
        stats.strokes.add(node.strokeWeight);
      }
    }
  }

  // src/import/build.ts
  var rgb = (hex2) => ({ r: parseInt(hex2.slice(1, 3), 16) / 255, g: parseInt(hex2.slice(3, 5), 16) / 255, b: parseInt(hex2.slice(5, 7), 16) / 255 });
  var clamp01 = (v) => Math.max(0, Math.min(1, v));
  function invert(m) {
    const [[a, c, e], [b, d, f]] = m, det = a * d - b * c || 1e-9;
    return [[d / det, -c / det, (c * f - d * e) / det], [-b / det, a / det, (b * e - a * f) / det]];
  }
  function figmaPaint(paint, box) {
    if (paint.type === "SOLID") return { type: "SOLID", color: rgb(paint.color), opacity: clamp01(paint.opacity) };
    const w = box.width || 1, h = box.height || 1, norm = (p) => [(p[0] - box.x) / w, (p[1] - box.y) / h];
    const stops = paint.stops.map(([position, color]) => ({ position: clamp01(position), color: __spreadProps(__spreadValues({}, rgb(color)), { a: 1 }) }));
    let m;
    if (paint.type === "LINEAR") {
      const s = norm(paint.from), e = norm(paint.to), a = [e[0] - s[0], e[1] - s[1]], b = [-a[1], a[0]];
      m = [[a[0], b[0], s[0] - 0.5 * b[0]], [a[1], b[1], s[1] - 0.5 * b[1]]];
    } else {
      const c = norm(paint.center), x = [2 * paint.rx[0] / w, 2 * paint.rx[1] / h], y = [2 * paint.ry[0] / w, 2 * paint.ry[1] / h];
      m = [[x[0], y[0], c[0] - 0.5 * x[0] - 0.5 * y[0]], [x[1], y[1], c[1] - 0.5 * x[1] - 0.5 * y[1]]];
    }
    return { type: paint.type === "LINEAR" ? "GRADIENT_LINEAR" : "GRADIENT_RADIAL", gradientTransform: invert(m), gradientStops: stops, opacity: clamp01(paint.opacity) };
  }
  function shift(d, dx, dy) {
    let axis = 0;
    return d.split(" ").map((token) => {
      if (/^[A-Za-z]$/.test(token)) {
        axis = 0;
        return token;
      }
      const value = Number(token) + (axis++ % 2 ? dy : dx);
      return String(Math.round(value * 100) / 100);
    }).join(" ");
  }
  async function buildPath(item, parent, ctx) {
    var _a, _b, _c, _d, _e;
    const node = figma.createVector();
    parent.appendChild(node);
    node.vectorPaths = [{ windingRule: item.rule, data: shift(item.d, -item.bounds[0], -item.bounds[1]) }];
    node.x = item.bounds[0];
    node.y = item.bounds[1];
    if (item.type === "clip") {
      node.name = "Clip";
      node.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }];
      node.isMask = true;
      return node;
    }
    node.fills = item.fill ? [figmaPaint(item.fill, node)] : [];
    if (item.stroke) {
      node.strokes = [figmaPaint(item.stroke, node)];
      node.strokeWeight = (_a = item.strokeWeight) != null ? _a : 1;
      node.strokeAlign = "CENTER";
      node.strokeCap = (_b = item.cap) != null ? _b : "NONE";
      node.strokeJoin = (_c = item.join) != null ? _c : "MITER";
      node.strokeMiterLimit = Math.max(1, Math.min((_d = item.miter) != null ? _d : 10, 100));
      if ((_e = item.dash) == null ? void 0 : _e.length) node.dashPattern = item.dash;
    } else node.strokes = [];
    if (item.blend && item.blend !== "NORMAL") node.blendMode = item.blend;
    return node;
  }
  async function buildImage(item, parent, images) {
    const bytes = images[item.id];
    if (!bytes) return null;
    const m = item.matrix, hash = figma.createImage(bytes).hash, opacity = clamp01(item.opacity);
    if (item.crop) {
      const [x0, y0, x1, y1] = item.crop, w2 = x1 - x0, h2 = y1 - y0, left = m[4], top = m[5] + m[3], width = m[0], height = -m[3];
      if (w2 < 0.01 || h2 < 0.01) return null;
      const node2 = figma.createRectangle();
      parent.appendChild(node2);
      node2.name = "Image";
      node2.resize(w2, h2);
      node2.x = x0;
      node2.y = y0;
      node2.fills = [{ type: "IMAGE", imageHash: hash, scaleMode: "CROP", imageTransform: [[w2 / width, 0, (x0 - left) / width], [0, h2 / height, (y0 - top) / height]], opacity }];
      if (item.blend && item.blend !== "NORMAL") node2.blendMode = item.blend;
      return node2;
    }
    const at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const tl = at(0, 1), tr = at(1, 1), bl = at(0, 0), ex = [tr[0] - tl[0], tr[1] - tl[1]], ey = [bl[0] - tl[0], bl[1] - tl[1]];
    const w = Math.hypot(...ex), h = Math.hypot(...ey);
    if (w < 0.01 || h < 0.01) return null;
    const node = figma.createRectangle();
    parent.appendChild(node);
    node.name = "Image";
    node.resize(w, h);
    try {
      node.relativeTransform = [[ex[0] / w, ey[0] / h, tl[0]], [ex[1] / w, ey[1] / h, tl[1]]];
    } catch (e) {
      node.x = Math.min(tl[0], tr[0], bl[0]);
      node.y = Math.min(tl[1], tr[1], bl[1]);
    }
    node.fills = [{ type: "IMAGE", imageHash: hash, scaleMode: "FILL", opacity }];
    if (item.blend && item.blend !== "NORMAL") node.blendMode = item.blend;
    return node;
  }
  async function buildText(item, parent, ctx) {
    var _a, _b;
    const node = figma.createText();
    parent.appendChild(node);
    const fonts2 = item.segments.map((s) => {
      var _a2;
      return (_a2 = ctx.fonts.get(s.font)) != null ? _a2 : { family: "Inter", style: "Regular" };
    });
    for (const font of new Set(fonts2.map((f) => JSON.stringify(f)))) await figma.loadFontAsync(JSON.parse(font));
    node.fontName = fonts2[0];
    node.characters = item.segments.map((s) => s.text).join("");
    let start = 0;
    item.segments.forEach((segment, i) => {
      const end = start + segment.text.length;
      if (end > start) {
        node.setRangeFontName(start, end, fonts2[i]);
        node.setRangeFontSize(start, end, Math.max(1, segment.size));
        node.setRangeFills(start, end, segment.fill ? [figmaPaint(segment.fill, node)] : []);
        if (segment.letterSpacing) node.setRangeLetterSpacing(start, end, { unit: "PIXELS", value: segment.letterSpacing });
      }
      start = end;
    });
    const stroke = (_a = item.segments.find((s) => s.stroke)) == null ? void 0 : _a.stroke;
    if (stroke) {
      node.strokes = [figmaPaint(stroke, node)];
      node.strokeWeight = Math.max(0.25, item.size / 40);
    }
    const glyph = (item.ascent - item.descent) * item.size, lineHeight = (_b = item.lineHeight) != null ? _b : glyph;
    node.lineHeight = { unit: "PIXELS", value: Math.max(1, lineHeight) };
    node.textAutoResize = "WIDTH_AND_HEIGHT";
    node.textAlignHorizontal = item.align;
    const lines = node.characters.split("\n");
    let at = 0;
    lines.forEach((line, i) => {
      var _a2, _b2;
      const space = (_b2 = (_a2 = item.spacing) == null ? void 0 : _a2[i]) != null ? _b2 : 0;
      if (space > 0.05 && line.length) node.setRangeParagraphSpacing(at, at + line.length, space);
      at += line.length + 1;
    });
    fitWidth(node, item, lines);
    const baseline = (lineHeight - glyph) / 2 + item.ascent * item.size;
    if (Math.abs(item.angle) < 1e-3) {
      const x = item.align === "LEFT" ? item.left : item.align === "RIGHT" ? item.right - node.width : (item.left + item.right) / 2 - node.width / 2;
      node.x = x;
      node.y = item.origin[1] - baseline;
    } else {
      const cos = Math.cos(item.angle), sin = Math.sin(item.angle);
      node.relativeTransform = [[cos, -sin, item.origin[0] + baseline * sin], [sin, cos, item.origin[1] - baseline * cos]];
    }
    return node;
  }
  function fitWidth(node, item, lines) {
    var _a;
    if (!((_a = item.widths) == null ? void 0 : _a.length) || item.widths.length !== lines.length) return;
    const target = Math.max(...item.widths), widest = item.widths.indexOf(target), count = lines[widest].length;
    if (count < 2 || target <= 0) return;
    let extra = 0;
    for (let pass = 0; pass < 2; pass++) {
      const off = target - node.width;
      if (Math.abs(off) < Math.max(0.5, target * 5e-3)) return;
      extra = Math.max(-0.15 * item.size, Math.min(0.15 * item.size, extra + off / count));
      let start = 0;
      for (const segment of item.segments) {
        const end = start + segment.text.length;
        if (end > start) node.setRangeLetterSpacing(start, end, { unit: "PIXELS", value: (segment.letterSpacing || 0) + extra });
        start = end;
      }
    }
  }
  async function buildItems(items, parent, ctx, images) {
    const made = [];
    for (const item of items) {
      if (item.type === "path") {
        const node = await buildPath(item, parent, ctx);
        if (ctx.tokens) await bindNode(node, ctx.tokens, ctx.stats);
        made.push(node);
      } else if (item.type === "image") {
        const node = await buildImage(item, parent, images);
        if (node) made.push(node);
      } else if (item.type === "text") {
        const node = await buildText(item, parent, ctx);
        if (ctx.tokens) await bindNode(node, ctx.tokens, ctx.stats);
        made.push(node);
      } else if (item.type === "softmask") {
        const [art, ...rest] = item.children, shapes = await buildItems(art.children, parent, ctx, images);
        if (!shapes.length) continue;
        const mask = shapes.length === 1 ? shapes[0] : figma.group(shapes, parent);
        mask.name = "Mask";
        mask.isMask = true;
        mask.maskType = item.luminance ? "LUMINANCE" : "ALPHA";
        const layers = await buildItems(rest, parent, ctx, images);
        if (!layers.length) {
          mask.remove();
          continue;
        }
        const group = figma.group([mask, ...layers], parent);
        group.name = "Mask group";
        made.push(group);
      } else {
        const layers = [];
        if (item.type === "clip") layers.push(await buildPath(item, parent, ctx));
        layers.push(...await buildItems(item.children, parent, ctx, images));
        if (item.type === "clip" && layers.length < 2) {
          layers[0].remove();
          continue;
        }
        if (!layers.length) continue;
        const group = figma.group(layers, parent);
        group.name = item.type === "clip" ? "Clip group" : "Group";
        if (item.type === "group") {
          if (item.opacity < 1) group.opacity = clamp01(item.opacity);
          if (item.blend !== "NORMAL") group.blendMode = item.blend;
        }
        made.push(group);
      }
    }
    return made;
  }
  async function buildPage(page, name, position, ctx) {
    const frame = figma.createFrame();
    frame.name = name;
    frame.resize(Math.max(1, page.width), Math.max(1, page.height));
    frame.x = position.x;
    frame.y = position.y;
    frame.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
    frame.clipsContent = true;
    await buildItems(page.nodes, frame, ctx, page.images);
    return frame;
  }
  var compact = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  async function fontIndex() {
    var _a;
    const byKey = /* @__PURE__ */ new Map(), families = /* @__PURE__ */ new Map();
    for (const { fontName } of await figma.listAvailableFontsAsync()) {
      byKey.set(compact(fontName.family + fontName.style), fontName);
      if (/^regular$/i.test(fontName.style) || !byKey.has(compact(fontName.family))) byKey.set(compact(fontName.family), fontName);
      const list = (_a = families.get(fontName.family)) != null ? _a : [];
      list.push(fontName);
      families.set(fontName.family, list);
    }
    return { byKey, families };
  }
  function matchFont(pdfName, index) {
    const [base, style = ""] = pdfName.split(/[-,]/, 2), trim = (s) => s.replace(/(PSMT|PS|MT)$/, "");
    for (const key of [base + style, trim(base) + trim(style), trim(base) + style, style ? "" : base, style ? "" : trim(base)]) {
      if (!key) continue;
      const found = index.byKey.get(compact(key));
      if (found) return found;
    }
    return null;
  }
  var WEIGHTS = ["thin", "extralight", "light", "regular", "medium", "semibold", "bold", "extrabold", "black"];
  function replacementFont(pdfName, family, index) {
    var _a, _b, _c;
    const styles = (_a = index.families.get(family)) != null ? _a : [{ family: "Inter", style: "Regular" }];
    const want = compact((_b = pdfName.split(/[-,]/, 2)[1]) != null ? _b : ""), italic = /italic|oblique/.test(want);
    const weight = (_c = [...WEIGHTS].reverse().find((w) => want.includes(w))) != null ? _c : "regular";
    const score = (f) => {
      const s = compact(f.style);
      return (s.replace(/italic|oblique/g, "") === weight || weight === "regular" && /^(regular|book|normal)$/.test(s.replace(/italic|oblique/g, "")) ? 2 : 0) + (/italic|oblique/.test(s) === italic ? 1 : 0);
    };
    return styles.slice().sort((a, b) => score(b) - score(a))[0];
  }

  // src/code.ts
  function isExportable(node) {
    return node.type === "FRAME" || node.type === "COMPONENT" || node.type === "INSTANCE";
  }
  var MAX_FRAMES = 300;
  var MAX_FRAME_BYTES = 200 * 1024 * 1024;
  var exporting = false;
  var cancelled = false;
  var acknowledge = null;
  var refreshTransferTimeout = null;
  var activeRequest;
  var pendingIndex = -1;
  var sessionPreferences;
  var queuedExport = null;
  var closed = false;
  function post(message) {
    if (!closed) figma.ui.postMessage(message);
  }
  function checkExport() {
    if (cancelled || closed) throw new Error("Cancelled");
  }
  figma.showUI(__html__, { width: 440, height: 740, themeColors: true });
  if (figma.pluginId) figma.root.setRelaunchData({ open: "Compress frames to PDF or import a PDF" });
  function frames() {
    return figma.currentPage.selection.filter((node) => isExportable(node));
  }
  function selection() {
    const nodes = frames();
    post({ type: "selection", frames: nodes.map((n) => ({ id: n.id, name: n.name })), ignored: figma.currentPage.selection.length - nodes.length });
  }
  async function sendSelection() {
    try {
      selection();
    } catch (e) {
      post({ type: "selection-error", message: "Could not read your selection. Select the frames again." });
    }
  }
  var importSelected = "";
  var selectionKey = (nodes) => nodes.map((n) => n.id).sort().join(",");
  function selectFromImport(nodes) {
    importSelected = selectionKey(nodes);
    figma.currentPage.selection = nodes;
    figma.viewport.scrollAndZoomIntoView(nodes);
  }
  var strings = (v, count = 50) => Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, count).map((x) => x.slice(0, 200)) : [];
  var fonts = null;
  var loadFonts = async () => fonts != null ? fonts : fonts = await fontIndex();
  var importJob = null;
  var fontNamesIn = (items, names = /* @__PURE__ */ new Set()) => {
    var _a;
    for (const item of items) {
      (_a = item.segments) == null ? void 0 : _a.forEach((s) => names.add(s.font));
      if (item.children) fontNamesIn(item.children, names);
    }
    return names;
  };
  async function onImport(msg) {
    var _a, _b, _c, _d, _e, _f, _g, _h;
    if (msg.type === "import-fonts") {
      const index = await loadFonts();
      const list = ((_a = msg.names) != null ? _a : []).filter((n) => typeof n === "string").slice(0, 500).map((name) => ({ name, found: matchFont(name, index) }));
      post({ type: "import-fonts", fonts: list, families: [...index.families.keys()].sort((a, b) => a.localeCompare(b)) });
    } else if (msg.type === "design-systems") {
      post({ type: "design-systems", systems: await designSystems() });
    } else if (msg.type === "design-system-modes" && Array.isArray(msg.ids)) {
      const ids = strings(msg.ids);
      post({ type: "design-system-modes", ids, modes: await designSystemModes(ids) });
    } else if (msg.type === "import-start" && typeof msg.requestId === "number") {
      const options = (_b = msg.options) != null ? _b : {};
      const tokens = await loadTokens(strings(options.designSystems), (_c = options.variableMode) != null ? _c : "");
      const top = figma.currentPage.children, view = figma.viewport.bounds;
      const next = top.length ? { x: Math.max(...top.map((n) => n.x + n.width)) + 200, y: Math.min(...top.map((n) => n.y)) } : { x: Math.round(view.x + 100), y: Math.round(view.y + 100) };
      importJob = { requestId: msg.requestId, options, tokens, stats: emptyStats(), frames: [], next, replaced: /* @__PURE__ */ new Map(), warnings: {} };
      post({ type: "import-ready", requestId: msg.requestId });
    } else if (msg.type === "import-page" && importJob && msg.requestId === importJob.requestId && msg.page) {
      const job = importJob, index = await loadFonts(), page = msg.page, map = /* @__PURE__ */ new Map();
      for (const name of fontNamesIn(page.nodes)) {
        const found = matchFont(name, index);
        if (found) {
          map.set(name, found);
          continue;
        }
        const family = (_e = (_d = job.options.replacements) == null ? void 0 : _d[name]) != null ? _e : "Inter";
        map.set(name, replacementFont(name, index.families.has(family) ? family : "Inter", index));
        job.replaced.set(name, index.families.has(family) ? family : "Inter");
      }
      try {
        const frame = await buildPage(page, `Page ${(_f = msg.n) != null ? _f : job.frames.length + 1}`, job.next, { fonts: map, tokens: job.tokens, stats: job.stats });
        job.frames.push(frame);
        for (const [k, v] of Object.entries((_g = page.warnings) != null ? _g : {})) job.warnings[k] = ((_h = job.warnings[k]) != null ? _h : 0) + v;
        if (job.options.arrange === "column") job.next = { x: job.next.x, y: frame.y + frame.height + 100 };
        else job.next = { x: frame.x + frame.width + 100, y: job.next.y };
        post({ type: "import-page-done", requestId: job.requestId, index: msg.index });
      } catch (error) {
        post({ type: "import-error", requestId: job.requestId, message: `Page ${msg.n} could not be imported: ${error instanceof Error ? error.message : String(error)}` });
      }
    } else if (msg.type === "import-finish" && importJob && msg.requestId === importJob.requestId) {
      const job = importJob;
      importJob = null;
      if (job.frames.length) selectFromImport(job.frames);
      post({
        type: "import-done",
        requestId: job.requestId,
        pages: job.frames.length,
        system: job.tokens ? { name: job.tokens.name, mode: job.tokens.mode } : null,
        colors: job.stats.colors.size,
        sizes: job.stats.sizes.size,
        strokes: job.stats.strokes.size,
        unmatched: job.stats.unmatched.size,
        unmatchedNodes: job.stats.unmatchedNodes.slice(0, 5e3),
        replaced: [...job.replaced].map(([from, to]) => ({ from, to })),
        warnings: job.warnings
      });
    } else if (msg.type === "select-nodes" && Array.isArray(msg.ids)) {
      const nodes = (await Promise.all(msg.ids.slice(0, 5e3).map((id) => figma.getNodeByIdAsync(id)))).filter((n) => !!n && "visible" in n);
      if (nodes.length) selectFromImport(nodes);
    }
  }
  var IMPORT_MESSAGES = /* @__PURE__ */ new Set(["import-fonts", "design-systems", "design-system-modes", "import-start", "import-page", "import-finish", "select-nodes"]);
  async function onMessage(msg) {
    var _a;
    if (closed || !msg || typeof msg !== "object") return;
    if (IMPORT_MESSAGES.has(msg.type)) {
      try {
        await onImport(msg);
      } catch (error) {
        post({ type: "import-error", requestId: msg.requestId, message: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (msg.type === "resize") {
      if (typeof msg.width === "number" && Number.isFinite(msg.width) && typeof msg.height === "number" && Number.isFinite(msg.height)) {
        figma.ui.resize(Math.max(360, Math.min(2400, Math.round(msg.width))), Math.max(400, Math.min(1600, Math.round(msg.height))));
      }
    } else if (msg.type === "ready") {
      if (figma.pluginId) {
        try {
          sessionPreferences = await figma.clientStorage.getAsync("crisp-pdf-v1");
        } catch (e) {
        }
      }
      post({ type: "preferences", preferences: sessionPreferences });
      post({ type: "command", mode: figma.command === "import" ? "import" : figma.command === "compress" ? "compress" : null });
      await sendSelection();
    } else if (msg.type === "preferences" && msg.preferences && typeof msg.preferences === "object") {
      const p = msg.preferences;
      if (["smallest", "balanced", "print", "lossless"].includes(p.preset || "") && typeof p.filename === "string") {
        const text = (v, max = 200) => typeof v === "string" ? v.slice(0, max) : void 0;
        const replacements = {};
        if (p.replacements && typeof p.replacements === "object") {
          for (const [k, v] of Object.entries(p.replacements).slice(0, 200)) if (typeof v === "string") replacements[k.slice(0, 200)] = v.slice(0, 200);
        }
        sessionPreferences = {
          preset: p.preset,
          filename: p.filename.slice(0, 100),
          mode: p.mode === "import" ? "import" : "compress",
          importAs: p.importAs === "images" ? "images" : "layers",
          arrange: p.arrange === "column" ? "column" : "row",
          designSystems: Array.isArray(p.designSystems) ? strings(p.designSystems) : void 0,
          variableMode: text(p.variableMode),
          replacements
        };
        if (figma.pluginId) {
          try {
            await figma.clientStorage.setAsync("crisp-pdf-v1", sessionPreferences);
          } catch (e) {
          }
        }
      }
    } else if (msg.type === "cancel") {
      if (queuedExport && (msg.requestId == null || msg.requestId === queuedExport.requestId)) queuedExport = null;
      if (msg.requestId == null || msg.requestId === activeRequest) {
        cancelled = true;
        acknowledge == null ? void 0 : acknowledge();
      }
    } else if (msg.type === "ack" && msg.requestId === activeRequest && msg.index === pendingIndex) {
      acknowledge == null ? void 0 : acknowledge();
    } else if (msg.type === "frame-processing" && msg.requestId === activeRequest && msg.index === pendingIndex) {
      refreshTransferTimeout == null ? void 0 : refreshTransferTimeout();
    } else if (msg.type === "export") {
      if (exporting) {
        if (cancelled) {
          queuedExport = msg;
          post({ type: "export-waiting", requestId: msg.requestId });
        } else if (msg.requestId !== activeRequest) {
          post({ type: "export-error", requestId: msg.requestId, message: "A PDF export is already in progress." });
        }
        return;
      }
      const requestId = msg.requestId;
      activeRequest = requestId;
      exporting = true;
      cancelled = false;
      try {
        const ids = msg.ids || [];
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FRAMES || ids.some((id) => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) throw new Error("Choose 1\u2013300 unique frames.");
        const nodes = [];
        for (const id of ids) {
          checkExport();
          const node = await figma.getNodeByIdAsync(id);
          checkExport();
          if (!node || !isExportable(node) || ((_a = node.parent) == null ? void 0 : _a.type) === "DOCUMENT") throw new Error("A selected frame is no longer available. Select the frames again.");
          let ancestor = node;
          while (ancestor && ancestor.type !== "PAGE") ancestor = ancestor.parent;
          if (ancestor !== figma.currentPage) throw new Error("Export frames from the current page.");
          nodes.push(node);
        }
        for (let i = 0; i < nodes.length; i++) {
          checkExport();
          const node = nodes[i];
          post({ type: "export-progress", requestId, index: i, count: nodes.length, name: node.name });
          const bytes = await node.exportAsync({ format: "PDF", contentsOnly: true, useAbsoluteBounds: true });
          checkExport();
          if (bytes.length > MAX_FRAME_BYTES) throw new Error(`\u201C${node.name}\u201D alone exceeds 200 MiB in Figma\u2019s native PDF export. Reduce this frame\u2019s source images and try again.`);
          await new Promise((resolve2, reject) => {
            pendingIndex = i;
            let timeout;
            const cleanup = () => {
              clearTimeout(timeout);
              acknowledge = null;
              refreshTransferTimeout = null;
            };
            refreshTransferTimeout = () => {
              clearTimeout(timeout);
              timeout = setTimeout(() => {
                cleanup();
                reject(new Error("The PDF panel stopped responding. Reopen the plugin."));
              }, 3e4);
            };
            refreshTransferTimeout();
            acknowledge = () => {
              cleanup();
              resolve2();
            };
            try {
              post({ type: "frame-pdf", requestId, index: i, count: nodes.length, bytes });
            } catch (error) {
              cleanup();
              reject(error);
            }
          });
          checkExport();
        }
        post({ type: "export-complete", requestId });
      } catch (error) {
        post({ type: "export-error", requestId, message: error instanceof Error ? error.message : String(error) });
      } finally {
        exporting = false;
        acknowledge = null;
        activeRequest = void 0;
        pendingIndex = -1;
        const next = queuedExport;
        queuedExport = null;
        if (next && !closed) void onMessage(next);
      }
    }
  }
  figma.ui.onmessage = onMessage;
  figma.on("close", () => {
    closed = true;
    cancelled = true;
    queuedExport = null;
    acknowledge == null ? void 0 : acknowledge();
  });
  figma.on("selectionchange", () => {
    if (importSelected && selectionKey(figma.currentPage.selection) === importSelected) return;
    importSelected = "";
    void sendSelection();
  });
  figma.on("currentpagechange", () => {
    importSelected = "";
    void sendSelection();
  });
  void sendSelection();
})();
