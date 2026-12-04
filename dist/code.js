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
  var emptyStats = () => ({ numbers: 0, kept: { spacing: 0, radius: 0, border: 0 }, larger: 0, frames: 0, modes: /* @__PURE__ */ new Set() });
  var LIBRARY = "library:";
  async function designSystems() {
    const list = [];
    if ((await figma.variables.getLocalVariablesAsync("FLOAT")).length) list.push({ id: "file", name: "This file" });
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
  async function variablesOf(id) {
    if (id === "file") return figma.variables.getLocalVariablesAsync("FLOAT");
    if (!id.startsWith(LIBRARY)) return [];
    const name = id.slice(LIBRARY.length), result = [];
    for (const collection of (await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).filter((c) => c.libraryName === name)) {
      for (const v of await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collection.key)) {
        if (v.resolvedType !== "FLOAT") continue;
        try {
          result.push(await figma.variables.importVariableByKeyAsync(v.key));
        } catch (e) {
          continue;
        }
      }
    }
    return result;
  }
  async function loadSystem(ids) {
    const list = systemIds(ids);
    if (!list.length) return null;
    const variables = [], seen = /* @__PURE__ */ new Set();
    for (const [rank, id] of list.entries()) {
      for (const variable of await variablesOf(id)) {
        if (seen.has(variable.id)) continue;
        seen.add(variable.id);
        variables.push({ variable, rank });
      }
    }
    return { name: listed(list.map(nameOf)), libraries: list.filter((id) => id !== "file").map(nameOf), variables, collections: /* @__PURE__ */ new Map(), cache: /* @__PURE__ */ new Map() };
  }
  async function collectionOf(system, id) {
    var _a;
    if (!system.collections.has(id)) system.collections.set(id, await figma.variables.getVariableCollectionByIdAsync(id));
    return (_a = system.collections.get(id)) != null ? _a : null;
  }
  async function resolve(system, variable, modes, depth = 0) {
    var _a;
    const collection = await collectionOf(system, variable.variableCollectionId);
    if (!collection) return null;
    const value = variable.valuesByMode[(_a = modes.get(variable.variableCollectionId)) != null ? _a : collection.defaultModeId];
    if (value && typeof value === "object" && "type" in value && value.type === "VARIABLE_ALIAS") {
      const target = depth < 8 ? await figma.variables.getVariableByIdAsync(value.id) : null;
      return target ? resolve(system, target, modes, depth + 1) : null;
    }
    return value != null ? value : null;
  }
  var hundredths = (v) => Math.round(v * 100) / 100;
  async function pickModes(system, numbers) {
    const picked = /* @__PURE__ */ new Map(), sizes = [...new Set(numbers.map(hundredths))];
    for (const id of new Set(system.variables.map((v) => v.variable.variableCollectionId))) {
      const collection = await collectionOf(system, id);
      if (!collection || collection.modes.length < 2) continue;
      const own = system.variables.filter((v) => v.variable.variableCollectionId === id);
      const order = [...collection.modes].sort((a, b) => +(b.modeId === collection.defaultModeId) - +(a.modeId === collection.defaultModeId));
      let best = collection.defaultModeId, top = -1;
      for (const mode of order) {
        const modes = new Map(picked).set(id, mode.modeId), values = /* @__PURE__ */ new Set();
        for (const { variable } of own) {
          const value = await resolve(system, variable, modes);
          if (typeof value === "number") values.add(hundredths(value));
        }
        const score = sizes.filter((n) => values.has(n)).length;
        if (score > top) {
          top = score;
          best = mode.modeId;
        }
      }
      picked.set(id, best);
    }
    return picked;
  }
  async function modesOf(system, picked) {
    var _a, _b;
    const list = [];
    for (const [id, modeId] of picked) {
      const collection = await collectionOf(system, id);
      if (collection) list.push({ id, collection, modeId, name: (_b = (_a = collection.modes.find((m) => m.modeId === modeId)) == null ? void 0 : _a.name) != null ? _b : "", isDefault: modeId === collection.defaultModeId });
    }
    return list;
  }
  async function tokensIn(system, picked) {
    const key = JSON.stringify([...picked].sort()), cached = system.cache.get(key);
    if (cached) return cached;
    const tokens = { numbers: [] };
    for (const { variable, rank } of system.variables) {
      const value = await resolve(system, variable, picked);
      if (variable.resolvedType === "FLOAT" && typeof value === "number") tokens.numbers.push({ variable, value, scopes: variable.scopes, rank, component: wordsOf(variable.name).some((w) => COMPONENT.has(w)) });
    }
    system.cache.set(key, tokens);
    return tokens;
  }
  var COMPONENT = new Set("component components button buttons btn cta link links input inputs field fields form checkbox radio toggle switch chip chips badge badges tab tabs tooltip tooltips menu menus dropdown select slider modal dialog nav navigation navbar avatar toast snackbar card cards interactive action actions control controls hover hovered pressed active focus focused disabled selected visited".split(" "));
  var wordsOf = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  var NAMED = {
    GAP: /spac|gap|pad|margin|inset|gutter/i,
    CORNER_RADIUS: /radi|round|corner/i,
    STROKE_FLOAT: /border|stroke|outline/i,
    FONT_SIZE: /(font|text|type)[^a-z]?size|size[^a-z]?(font|text)/i,
    LINE_HEIGHT: /line[^a-z]?height|leading/i,
    LETTER_SPACING: /letter|tracking/i,
    PARAGRAPH_SPACING: /paragraph/i,
    FONT_WEIGHT: /weight/i
  };
  var ORDER = ["CORNER_RADIUS", "FONT_SIZE", "LINE_HEIGHT", "LETTER_SPACING", "PARAGRAPH_SPACING", "FONT_WEIGHT", "STROKE_FLOAT", "GAP"];
  var namedFor = (name) => {
    var _a;
    return (_a = ORDER.find((use) => NAMED[use].test(name) && !(use === "GAP" && /font|line|letter|paragraph|text/i.test(name)))) != null ? _a : null;
  };
  function meantFor(token, scope) {
    if (token.component) return 0;
    const named2 = namedFor(token.variable.name), scopes = token.scopes;
    if (scopes.includes(scope) && !(named2 && named2 !== scope && !scopes.includes(named2))) return 1;
    if (named2 !== scope) return 0;
    return scopes.includes("ALL_SCOPES") ? 1 : 2;
  }
  var BEYOND = 1.25;
  function numberFor(tokens, value, scope, pill = 0) {
    const meant = tokens.numbers.filter((t) => meantFor(t, scope) === 1), list = meant.length ? meant : tokens.numbers.filter((t) => meantFor(t, scope) === 2);
    if (!list.length) return "none";
    const exact = list.find((t) => Math.abs(t.value - value) < 0.01);
    if (exact) return exact.variable;
    if (Math.abs(value) < 0.01) return null;
    if (pill) {
      const round = list.filter((t) => t.value >= pill - 0.5).sort((a, b) => a.value - b.value)[0];
      if (round) return round.variable;
    }
    if (scope === "GAP" && value > BEYOND * Math.max(...list.map((t) => t.value))) return "larger";
    return list.reduce((a, b) => Math.abs(b.value - value) < Math.abs(a.value - value) ? b : a).variable;
  }
  function bindNumber(node, fields, value, scope, kind, tokens, stats, pill = 0) {
    const found = numberFor(tokens, value, scope, pill);
    if (found === "none") {
      if (Math.abs(value) > 0.01) stats.kept[kind]++;
      return;
    }
    if (found === "larger") {
      stats.larger++;
      return;
    }
    if (!found) return;
    for (const field of fields) node.setBoundVariable(field, found);
    stats.numbers++;
  }
  function bindNode(node, tokens, stats) {
    var _a;
    if (node.type !== "VECTOR" && node.type !== "RECTANGLE" && node.type !== "FRAME") return;
    if (node.strokes.length && typeof node.strokeWeight === "number") bindNumber(node, ["strokeWeight"], node.strokeWeight, "STROKE_FLOAT", "border", tokens, stats);
    if (node.type !== "VECTOR") {
      const half = Math.min(node.width, node.height) / 2, sizes = /* @__PURE__ */ new Map();
      for (const field of ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"]) {
        const value = typeof node[field] === "number" ? node[field] : typeof node.cornerRadius === "number" ? node.cornerRadius : 0;
        if (value > 0.01) {
          const key = Math.round(value * 100) / 100;
          sizes.set(key, [...(_a = sizes.get(key)) != null ? _a : [], field]);
        }
      }
      for (const [value, fields] of sizes) bindNumber(node, fields, value, "CORNER_RADIUS", "radius", tokens, stats, value >= half - 0.5 ? half : 0);
    }
    if (node.type === "FRAME" && node.layoutMode !== "NONE") {
      const fields = node.primaryAxisAlignItems === "SPACE_BETWEEN" ? ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] : ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "itemSpacing"];
      for (const field of fields) if (node[field] > 0.01) bindNumber(node, [field], node[field], "GAP", "spacing", tokens, stats);
    }
  }

  // src/import/build.ts
  function tracker(report) {
    let phase = "layers", done = 0, total = 0, last = 0;
    const send = async (force) => {
      if (!report || !force && Date.now() - last < 50) return;
      last = Date.now();
      await report(phase, done, total);
    };
    return {
      async phase(next, count = 0) {
        phase = next;
        done = 0;
        total = count;
        await send(true);
      },
      async tick() {
        done++;
        await send(done === total);
      }
    };
  }
  var countItems = (items) => items.reduce((n, item) => n + (item.type === "clip" ? 1 + countItems(item.children) : "children" in item ? countItems(item.children) : 1), 0);
  var countNodes = (node) => "isMask" in node && node.isMask ? 0 : 1 + kids(node).reduce((n, k) => n + countNodes(k), 0);
  var rgb = (hex) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });
  var clamp01 = (v) => Math.max(0, Math.min(1, v));
  function invert(m) {
    const [[a, c, e], [b, d, f]] = m, det = a * d - b * c || 1e-9;
    return [[d / det, -c / det, (c * f - d * e) / det], [-b / det, a / det, (b * e - a * f) / det]];
  }
  function figmaPaint(paint, box) {
    if (paint.type === "SOLID") return { type: "SOLID", color: rgb(paint.color), opacity: clamp01(paint.opacity) };
    const w = box.width || 1, h = box.height || 1, norm = (p) => [(p[0] - box.x) / w, (p[1] - box.y) / h];
    const stops = paint.stops.map(([position, color, alpha]) => ({ position: clamp01(position), color: __spreadProps(__spreadValues({}, rgb(color)), { a: clamp01(alpha != null ? alpha : 1) }) }));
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
  function paintShape(node, item) {
    var _a, _b, _c, _d, _e, _f;
    node.fills = item.fill ? [figmaPaint(item.fill, node)] : [];
    if (item.stroke) {
      node.strokes = [figmaPaint(item.stroke, node)];
      node.strokeWeight = (_a = item.strokeWeight) != null ? _a : 1;
      node.strokeAlign = (_b = item.align) != null ? _b : "CENTER";
      node.strokeCap = (_c = item.cap) != null ? _c : "NONE";
      node.strokeJoin = (_d = item.join) != null ? _d : "MITER";
      node.strokeMiterLimit = Math.max(1, Math.min((_e = item.miter) != null ? _e : 10, 16));
      if ((_f = item.dash) == null ? void 0 : _f.length) node.dashPattern = item.dash;
    } else node.strokes = [];
    if (item.blend && item.blend !== "NORMAL") node.blendMode = item.blend;
  }
  async function buildPath(item, parent) {
    if (item.type === "path" && item.parts && item.parts.length > 1) return buildParts(item, parent);
    if (item.type === "path" && item.box) return buildBox(item, parent);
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
    paintShape(node, item);
    return node;
  }
  function buildParts(item, parent) {
    const vector = (part) => {
      var _a;
      const node = figma.createVector();
      parent.appendChild(node);
      const [x, y] = (_a = part.bounds) != null ? _a : item.bounds;
      node.vectorPaths = [{ windingRule: part.rule, data: shift(part.d, -x, -y) }];
      node.x = x;
      node.y = y;
      node.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }];
      node.strokes = [];
      return node;
    };
    const [first, ...rest] = item.parts;
    let shape = vector(first);
    for (const part of rest) {
      const next = vector(part), pair = [shape, next];
      shape = part.op === "SUBTRACT" ? figma.subtract(pair, parent) : part.op === "INTERSECT" ? figma.intersect(pair, parent) : part.op === "EXCLUDE" ? figma.exclude(pair, parent) : figma.union(pair, parent);
    }
    shape.name = "Shape";
    paintShape(shape, item);
    return shape;
  }
  var boxes = /* @__PURE__ */ new WeakSet();
  var named = /* @__PURE__ */ new WeakSet();
  function buildBox(item, parent) {
    const [x0, y0, x1, y1] = item.bounds, node = figma.createRectangle();
    parent.appendChild(node);
    node.name = "Rectangle";
    node.resize(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0));
    node.x = x0;
    node.y = y0;
    const [tl, tr, br, bl] = item.box.radii;
    if (tl === tr && tr === br && br === bl) {
      if (tl > 0) node.cornerRadius = tl;
    } else {
      node.topLeftRadius = tl;
      node.topRightRadius = tr;
      node.bottomRightRadius = br;
      node.bottomLeftRadius = bl;
    }
    paintShape(node, item);
    if (!item.blend || item.blend === "NORMAL") boxes.add(node);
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
        if (segment.underline || segment.strike) node.setRangeTextDecoration(start, end, segment.underline ? "UNDERLINE" : "STRIKETHROUGH");
        if (segment.caps) node.setRangeTextCase(start, end, "UPPER");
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
    if (item.wrap) {
      node.resize(Math.max(1, item.wrap), node.height);
      node.textAutoResize = "HEIGHT";
    } else node.textAutoResize = "WIDTH_AND_HEIGHT";
    node.textAlignHorizontal = item.wrap || item.align !== "JUSTIFIED" ? item.align : "LEFT";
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
      const x = item.wrap || item.align === "LEFT" || item.align === "JUSTIFIED" ? item.left : item.align === "RIGHT" ? item.right - node.width : (item.left + item.right) / 2 - node.width / 2;
      node.x = x;
      node.y = item.origin[1] - baseline;
      if (item.ink) toInk(node, item, ctx.root);
    } else {
      const cos = Math.cos(item.angle), sin = Math.sin(item.angle);
      node.relativeTransform = [[cos, -sin, item.origin[0] + baseline * sin], [sin, cos, item.origin[1] - baseline * cos]];
    }
    return node;
  }
  function toInk(node, item, root) {
    const drawn = node.absoluteRenderBounds, top = item.ink[1];
    if (!drawn || drawn.height <= 0) return;
    const off = top - (drawn.y - root.absoluteTransform[1][2]);
    if (Math.abs(off) < 1.5 * item.size) node.y += off;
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
      if (item.type === "path" || item.type === "image" || item.type === "text") {
        const node = item.type === "path" ? await buildPath(item, parent) : item.type === "image" ? await buildImage(item, parent, images) : await buildText(item, parent, ctx);
        if (node) made.push(asLayer(node, item));
        await ctx.track.tick();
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
        made.push(asLayer(group, item));
      } else {
        const layers = [];
        if (item.type === "clip") {
          layers.push(await buildPath(item, parent));
          await ctx.track.tick();
        }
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
        made.push(asLayer(group, item));
      }
    }
    if (parent === ctx.root) await ctx.track.phase("layout");
    return arrange(made, parent, ctx);
  }
  function asLayer(node, item) {
    var _a;
    if (item.name) {
      node.name = item.name.slice(0, 200);
      named.add(node);
    }
    const blended = node;
    if (item.layerOpacity !== void 0 && item.layerOpacity < 1) blended.opacity = clamp01(item.layerOpacity);
    if (item.layerBlend && item.layerBlend !== "NORMAL") blended.blendMode = item.layerBlend;
    if ((_a = item.effects) == null ? void 0 : _a.length) blended.effects = item.effects.map((e) => {
      const color = __spreadProps(__spreadValues({}, rgb(e.color)), { a: clamp01(e.opacity) }), offset = { x: e.offset[0], y: e.offset[1] }, radius = Math.max(0, e.radius);
      const spread = node.type === "RECTANGLE" || node.type === "FRAME" ? e.spread : 0;
      return e.type === "DROP_SHADOW" ? { type: "DROP_SHADOW", color, offset, radius, spread, visible: true, blendMode: "NORMAL", showShadowBehindNode: false } : { type: "INNER_SHADOW", color, offset, radius, spread, visible: true, blendMode: "NORMAL" };
    });
    if (item.outline && "strokes" in node) {
      const shape = node;
      shape.strokes = [figmaPaint(item.outline.paint, node)];
      shape.strokeWeight = Math.max(0.01, item.outline.weight);
      shape.strokeAlign = item.outline.align;
    }
    if (item.hidden) node.visible = false;
    return node;
  }
  var areaOf = (n) => ({ x: n.x, y: n.y, w: n.width, h: n.height });
  var within = (o, i) => i.x >= o.x - 0.5 && i.y >= o.y - 0.5 && i.x + i.w <= o.x + o.w + 0.5 && i.y + i.h <= o.y + o.h + 0.5;
  var meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  var reach = (o, by) => ({ x: o.x - by, y: o.y - by, w: o.w + 2 * by, h: o.h + 2 * by });
  var union = (u, r) => ({ x: Math.min(u.x, r.x), y: Math.min(u.y, r.y), w: Math.max(u.x + u.w, r.x + r.w) - Math.min(u.x, r.x), h: Math.max(u.y + u.h, r.y + r.h) - Math.min(u.y, r.y) });
  var kids = (n) => "children" in n ? n.children : [];
  var firstText = (n) => n.type === "TEXT" ? n : kids(n).reduce((found, k) => found != null ? found : firstText(k), null);
  var thin = (n) => (n.type === "VECTOR" || n.type === "RECTANGLE") && Math.min(n.width, n.height) <= 3;
  var mean = (v) => v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 100) / 100 : 0;
  var hundredth = (v) => Math.max(0, Math.round(v * 100) / 100);
  function arrange(made, parent, ctx) {
    let list = made.slice();
    const candidates = list.filter((n) => boxes.has(n) && n.visible && n.opacity === 1).sort((a, b) => a.width * a.height - b.width * b.height);
    for (const box of candidates) {
      const at = list.indexOf(box), b = areaOf(box);
      if (at < 0 || b.w * b.h > ctx.area / 2) continue;
      const inside = [], across = [];
      let border = null;
      for (const n of list.slice(at + 1)) {
        if (!n.visible) continue;
        const r = areaOf(n);
        if (!meets(b, r)) continue;
        if (!within(b, r)) {
          if (thin(n) && within(reach(b, 12), r)) inside.push(n);
          else across.push(r);
          continue;
        }
        if (!border && boxes.has(n) && !box.strokes.length && Array.isArray(n.fills) && !n.fills.length && Math.abs(r.x - b.x) + Math.abs(r.y - b.y) + Math.abs(r.w - b.w) + Math.abs(r.h - b.h) < 1) {
          border = n;
          continue;
        }
        inside.push(n);
      }
      if (across.some((r) => inside.some((n) => meets(r, areaOf(n))))) continue;
      if (!inside.some((n) => firstText(n)) || inside.some((n) => "rotation" in n && Math.abs(n.rotation) > 0.01 || "isMask" in n && n.isMask)) continue;
      const plan = layout(inside, b);
      if (!plan) continue;
      const content = inside.filter((n) => !plan.dividers.has(n)).map(areaOf).reduce(union);
      const frame = figma.createFrame();
      parent.insertChild(parent.children.indexOf(box), frame);
      frame.name = named.has(box) ? box.name : firstText(inside.find((n) => firstText(n))).characters.split("\n")[0].trim().slice(0, 40) || "Box";
      frame.fills = [...box.fills];
      const outline = border != null ? border : box;
      frame.strokes = [...outline.strokes];
      if (outline.strokes.length) {
        frame.strokeWeight = outline.strokeWeight;
        frame.strokeAlign = outline.strokeAlign;
        if (outline.dashPattern.length) frame.dashPattern = [...outline.dashPattern];
      }
      frame.effects = [...box.effects];
      frame.topLeftRadius = box.topLeftRadius;
      frame.topRightRadius = box.topRightRadius;
      frame.bottomRightRadius = box.bottomRightRadius;
      frame.bottomLeftRadius = box.bottomLeftRadius;
      frame.clipsContent = false;
      fill(frame, plan.tree, plan, plan.align);
      const left = hundredth(content.x - b.x), top = hundredth(content.y - b.y), right = hundredth(b.x + b.w - content.x - content.w), bottom = hundredth(b.y + b.h - content.y - content.h);
      const row = plan.mode === "HORIZONTAL", [lead, trail] = row ? [left, right] : [top, bottom];
      const even = (a, z) => Math.abs(a - z) <= Math.max(1, 0.1 * (a + z));
      const primary = even(lead, trail) ? "CENTER" : lead < trail ? "MIN" : "MAX";
      frame.primaryAxisAlignItems = primary === "CENTER" && plan.tree.items.length > 1 && plan.tree.gap > lead + trail ? "SPACE_BETWEEN" : primary;
      const slack = (a, z, edge) => edge === "MIN" ? [a, Math.min(a, z)] : edge === "MAX" ? [Math.min(a, z), z] : even(a, z) ? [Math.min(a, z), Math.min(a, z)] : [a, z];
      const acrossEdge = row ? primary : plan.align, downEdge = row ? plan.align : primary;
      [frame.paddingLeft, frame.paddingRight] = slack(left, right, acrossEdge);
      [frame.paddingTop, frame.paddingBottom] = slack(top, bottom, downEdge);
      frame.primaryAxisSizingMode = "FIXED";
      frame.counterAxisSizingMode = "FIXED";
      frame.resize(Math.max(0.01, b.w), Math.max(0.01, b.h));
      frame.x = b.x;
      frame.y = b.y;
      ctx.stats.frames++;
      list = list.filter((n) => !inside.includes(n) && n !== border);
      list[list.indexOf(box)] = frame;
      box.remove();
      border == null ? void 0 : border.remove();
    }
    return list;
  }
  function layout(nodes, b) {
    const areas = new Map(nodes.map((n) => [n, areaOf(n)]));
    if (nodes.length === 1) return { mode: "HORIZONTAL", align: "CENTER", tree: { run: true, items: nodes, gap: 0 }, dividers: /* @__PURE__ */ new Set(), areas };
    for (const loose of [false, true]) for (const mode of ["VERTICAL", "HORIZONTAL"]) {
      const down = mode === "VERTICAL", from = (n) => down ? n.y : n.x, to = (n) => down ? n.y + n.height : n.x + n.width;
      const dividers = new Set(nodes.filter((n) => thin(n) && (down ? n.height <= 3 && n.width >= b.w / 2 : n.width <= 3 && n.height >= b.h / 2)));
      const content = nodes.filter((n) => !dividers.has(n));
      if (!content.length) continue;
      const sorted = nodes.slice().sort((a, c) => from(a) - from(c)), gaps = [];
      for (let k = 1; k < sorted.length; k++) gaps.push(from(sorted[k]) - to(sorted[k - 1]));
      if (gaps.some((g) => g < -1)) continue;
      const lo = (n) => down ? n.x : n.y, size = (n) => down ? n.width : n.height;
      const spread = (f) => {
        const v = content.map(f);
        return Math.max(...v) - Math.min(...v);
      };
      const edges = [["MIN", spread(lo)], ["CENTER", spread((n) => lo(n) + size(n) / 2)], ["MAX", spread((n) => lo(n) + size(n))]];
      const fits = (down ? edges : [edges[1], edges[0], edges[2]]).filter(([, s]) => s < 2.5).sort((a, c) => a[1] - c[1]);
      const tree = runs(sorted, gaps.map((g) => Math.max(0, g)));
      if (fits.length) return { mode, align: fits[0][0], tree, dividers, areas };
      if (loose && content.length > 1) return { mode, align: "MIN", tree, dividers, areas };
    }
    return null;
  }
  function runs(items, gaps) {
    if (items.length < 2 || Math.max(...gaps) - Math.min(...gaps) <= 2) return { run: true, items, gap: mean(gaps) };
    const wide = Math.max(...gaps) - 2, out = [], outer = [];
    let run = [items[0]], inner = [];
    gaps.forEach((g, k) => {
      if (g >= wide) {
        out.push(run.length > 1 ? runs(run, inner) : run[0]);
        outer.push(g);
        run = [items[k + 1]];
        inner = [];
      } else {
        run.push(items[k + 1]);
        inner.push(g);
      }
    });
    out.push(run.length > 1 ? runs(run, inner) : run[0]);
    return { run: true, items: out, gap: mean(outer) };
  }
  function fill(frame, tree, plan, align) {
    frame.layoutMode = plan.mode;
    frame.primaryAxisSizingMode = "AUTO";
    frame.counterAxisSizingMode = "AUTO";
    frame.counterAxisAlignItems = align;
    frame.itemSpacing = tree.gap;
    const down = plan.mode === "VERTICAL";
    const start = (item) => "run" in item ? Math.min(...item.items.map(start)) : plan.dividers.has(item) ? Infinity : down ? plan.areas.get(item).x : plan.areas.get(item).y;
    const base = Math.min(...tree.items.map(start));
    for (const item of tree.items) {
      let into = frame;
      const offset = align === "MIN" ? start(item) - base : 0;
      if (offset > 2.5 && offset < Infinity) {
        into = figma.createFrame();
        frame.appendChild(into);
        into.name = "Offset";
        into.fills = [];
        into.clipsContent = false;
        into.layoutMode = plan.mode;
        into.primaryAxisSizingMode = "AUTO";
        into.counterAxisSizingMode = "AUTO";
        if (down) into.paddingLeft = hundredth(offset);
        else into.paddingTop = hundredth(offset);
      }
      if ("run" in item) {
        const stack = figma.createFrame();
        into.appendChild(stack);
        stack.name = "Stack";
        stack.fills = [];
        stack.clipsContent = false;
        fill(stack, item, plan, align);
      } else {
        into.appendChild(item);
        if (plan.dividers.has(item)) item.layoutAlign = "STRETCH";
      }
    }
  }
  async function bindAll(node, ctx) {
    if ("isMask" in node && node.isMask) return;
    bindNode(node, ctx.tokens, ctx.stats);
    await ctx.track.tick();
    for (const child of kids(node)) await bindAll(child, ctx);
  }
  function sizesOf(page) {
    const numbers = /* @__PURE__ */ new Set();
    const walk = (items) => {
      var _a, _b;
      for (const item of items) {
        if (item.type === "path") {
          if (item.stroke) numbers.add((_a = item.strokeWeight) != null ? _a : 1);
          (_b = item.box) == null ? void 0 : _b.radii.forEach((r) => {
            if (r > 0) numbers.add(r);
          });
        } else if ("children" in item) walk(item.children);
      }
    };
    walk(page.nodes);
    return [...numbers];
  }
  async function buildPage(page, name, position, ctx) {
    const frame = figma.createFrame();
    frame.name = name;
    frame.resize(Math.max(1, page.width), Math.max(1, page.height));
    frame.x = position.x;
    frame.y = position.y;
    const background = page.background === void 0 ? "#ffffff" : page.background;
    frame.fills = background ? [{ type: "SOLID", color: rgb(background) }] : [];
    frame.clipsContent = true;
    try {
      return await fillPage(frame, page, ctx);
    } catch (error) {
      if (!frame.removed) frame.remove();
      throw error;
    }
  }
  async function fillPage(frame, page, ctx) {
    let tokens = null;
    const track = tracker(ctx.progress);
    if (ctx.system) {
      await track.phase("tokens");
      const picked = await pickModes(ctx.system, sizesOf(page));
      for (const mode of await modesOf(ctx.system, picked)) {
        try {
          frame.setExplicitVariableModeForCollection(mode.collection, mode.modeId);
          if (!mode.isDefault) ctx.stats.modes.add(mode.name);
        } catch (e) {
          picked.set(mode.id, mode.collection.defaultModeId);
        }
      }
      tokens = await tokensIn(ctx.system, picked);
    }
    const page_ = __spreadProps(__spreadValues({}, ctx), { tokens, area: page.width * page.height, root: frame, track });
    await track.phase("layers", countItems(page.nodes));
    await buildItems(page.nodes, frame, page_, page.images);
    if (tokens) {
      await track.phase("binding", frame.children.reduce((n, child) => n + countNodes(child), 0));
      for (const child of frame.children) await bindAll(child, page_);
    }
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
    var _a, _b, _c, _d, _e, _f, _g, _h, _i;
    if (msg.type === "import-fonts") {
      const index = await loadFonts();
      const list = ((_a = msg.names) != null ? _a : []).filter((n) => typeof n === "string").slice(0, 500).map((name) => ({ name, found: matchFont(name, index) }));
      post({ type: "import-fonts", fonts: list, families: [...index.families.keys()].sort((a, b) => a.localeCompare(b)) });
    } else if (msg.type === "design-systems") {
      post({ type: "design-systems", systems: await designSystems() });
    } else if (msg.type === "import-start" && typeof msg.requestId === "number") {
      const options = (_b = msg.options) != null ? _b : {};
      const system = await loadSystem(strings(options.designSystems));
      const top = figma.currentPage.children, view = figma.viewport.bounds;
      const next = top.length ? { x: Math.max(...top.map((n) => n.x + n.width)) + 200, y: Math.min(...top.map((n) => n.y)) } : { x: Math.round(view.x + 100), y: Math.round(view.y + 100) };
      importJob = { requestId: msg.requestId, options, system, stats: emptyStats(), frames: [], next, replaced: /* @__PURE__ */ new Map(), warnings: {} };
      post({ type: "import-ready", requestId: msg.requestId });
    } else if (msg.type === "import-page" && importJob && msg.requestId === importJob.requestId && msg.page) {
      const job = importJob, index = await loadFonts(), page = msg.page, map = /* @__PURE__ */ new Map();
      for (const name of fontNamesIn(page.nodes)) {
        const found = matchFont(name, index);
        if (found) {
          map.set(name, found);
          continue;
        }
        const family = (_f = (_e = (_c = job.options.replacements) == null ? void 0 : _c[name]) != null ? _e : (_d = job.options.replacements) == null ? void 0 : _d[name.split(/[-,]/)[0]]) != null ? _f : "Inter";
        map.set(name, replacementFont(name, index.families.has(family) ? family : "Inter", index));
        job.replaced.set(name, index.families.has(family) ? family : "Inter");
      }
      try {
        const progress = async (phase, done, total) => {
          post({ type: "import-page-progress", requestId: job.requestId, index: msg.index, phase, done, total });
          await new Promise((resolve2) => setTimeout(resolve2, 0));
        };
        const name = typeof msg.name === "string" && msg.name.trim() ? msg.name.trim().slice(0, 200) : `Page ${(_g = msg.n) != null ? _g : job.frames.length + 1}`;
        const frame = await buildPage(page, name, job.next, { fonts: map, system: job.system, stats: job.stats, progress });
        job.frames.push(frame);
        for (const [k, v] of Object.entries((_h = page.warnings) != null ? _h : {})) job.warnings[k] = ((_i = job.warnings[k]) != null ? _i : 0) + v;
        if (job.options.arrange === "column") job.next = { x: job.next.x, y: frame.y + frame.height + 100 };
        else job.next = { x: frame.x + frame.width + 100, y: job.next.y };
        post({ type: "import-page-done", requestId: job.requestId, index: msg.index });
      } catch (error) {
        post({ type: "import-error", requestId: job.requestId, message: `${typeof msg.name === "string" && msg.name ? msg.name : `Page ${msg.n}`} could not be imported: ${error instanceof Error ? error.message : String(error)}` });
      }
    } else if (msg.type === "import-finish" && importJob && msg.requestId === importJob.requestId) {
      const job = importJob;
      importJob = null;
      if (job.frames.length) selectFromImport(job.frames);
      const stats = job.stats, system = job.system;
      post({
        type: "import-done",
        requestId: job.requestId,
        pages: job.frames.length,
        frames: stats.frames,
        system: system ? { name: system.name, modes: [...stats.modes] } : null,
        numbers: stats.numbers,
        kept: stats.kept,
        larger: stats.larger,
        replaced: [...job.replaced].map(([from, to]) => ({ from, to })),
        warnings: job.warnings
      });
    }
  }
  var IMPORT_MESSAGES = /* @__PURE__ */ new Set(["import-fonts", "design-systems", "import-start", "import-page", "import-finish"]);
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
      if (typeof p.filename === "string") {
        const within2 = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : void 0;
        const replacements = {};
        if (p.replacements && typeof p.replacements === "object") {
          for (const [k, v] of Object.entries(p.replacements).slice(0, 200)) if (typeof v === "string") replacements[k.slice(0, 200)] = v.slice(0, 200);
        }
        sessionPreferences = {
          preset: ["smallest", "balanced", "print", "lossless"].includes(p.preset || "") ? p.preset : "balanced",
          dpi: within2(p.dpi, 72, 600),
          quality: within2(p.quality, 40, 100),
          filename: p.filename.slice(0, 100),
          mode: p.mode === "import" ? "import" : "compress",
          importAs: p.importAs === "images" ? "images" : "layers",
          arrange: p.arrange === "column" ? "column" : "row",
          designSystems: Array.isArray(p.designSystems) ? strings(p.designSystems) : void 0,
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
