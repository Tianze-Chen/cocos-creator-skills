#!/usr/bin/env node
// Generates a demo page from one JSON spec, three ways, so that what a demo shows and what it is compared with cannot
// drift apart:
//   <name>.scene + <name>.scene.meta   a scene asset for the project
//   <name>.runtime.js                  a script that builds the same nodes through the engine API in a running preview page
//   <name>.reference.html              a web page with the same layout: ?mode=dom is drawn by the browser (what the text
//                                      should look like), ?mode=canvas draws every text with one canvas fillText (what the
//                                      platform canvas gives for the whole string, no wrapping)
// usage: node gen-demo-scene.mjs <project dir> <spec.json> [out dir]
// The scene and its meta are written to <out dir>/assets/, the other two to <out dir>/demo-output/; without an out dir
// the project dir is used.
// The scene is made from a scene the editor created, the "template": its objects (scene, canvas, camera, globals) are
// copied as they are, and only the name, the uuid and the clear colour are changed. The template is <project dir>/assets/
// scene.scene unless the spec names another one with "template". Writing into assets/ is not enough for the editor to see
// the scene: it imports the file when its window is next refreshed, or after a restart, and may rewrite the meta then.
//
// The spec:
//   {
//     "name": "my-demo",                    // file name and scene name: lower case letters, digits and dashes
//     "template": "scene.scene",            // optional, relative to assets/
//     "background": [28, 30, 36],
//     "nodes": [                            // every node is a child of the Canvas node
//       { "kind": "label", "name": "Title", "x": 0, "y": 352, "text": "Hello", "fontSize": 20, "ax": 0.5 },
//       { "kind": "label", "name": "Body", "x": -620, "y": 250, "text": "...", "w": 300, "h": 120, "overflow": 3 },
//       { "kind": "box", "name": "Panel", "x": 0, "y": -18, "w": 300, "h": 40, "color": [52, 56, 66] },
//       { "kind": "rich", "name": "Rich", "x": 0, "y": -100, "text": "<color=#ff8a8a>hi</color> there" },
//       { "kind": "editbox", "name": "Edit", "x": 0, "y": -200, "w": 284, "h": 32, "text": "...", "placeholder": "type here" }
//     ]
//   }
// x and y are in the coordinates of the Canvas node: the origin is the centre of the page, y goes up. A node is placed
// by its anchor (ax, ay; a label has 0, 1 by default, the top left corner).
// A label takes: fontSize (22), lineHeight (fontSize + 6), color ([r, g, b, a]), w (360), h (lineHeight), ax, ay,
// alignH (0 left, 1 centre, 2 right), alignV (0 top, 1 centre, 2 bottom), wrap (true), overflow (0 none, 1 clamp,
// 2 shrink, 3 resize height), cacheMode (0 none, 1 bitmap, 2 char), fontFamily ("Arial"), bold, italic, underline,
// outline ({ color, width }), shadow ({ color, offset: [x, y], blur }), direction (0 auto, 1 ltr, 2 rtl; left out: auto)
// and bitmapFont (the uuid of a bitmap font of the project).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

const [projectDir, specFile, outDir = projectDir] = process.argv.slice(2);
if (!projectDir || !specFile) {
    console.error('usage: node gen-demo-scene.mjs <project dir> <spec.json> [out dir]');
    process.exit(2);
}
const spec = JSON.parse(readFileSync(specFile, 'utf8'));
if (!/^[a-z0-9][a-z0-9-]*$/.test(spec.name || '')) { throw new Error('the name of the spec has to be lower case letters, digits and dashes'); }

const TEMPLATE = JSON.parse(readFileSync(join(projectDir, 'assets', spec.template || 'scene.scene'), 'utf8'));
const WHITE_SPRITE = '7d8f9b89-4fd1-4c9f-a3ab-38ec7cded7ca@f9941';    // the default sprite of the engine, a white square
const UI_2D = 33554432;
const BACKGROUND = spec.background || [28, 30, 36];
const INPUT_FLAG_DEFAULT = 5;                                          // EditBox.InputFlag (0 is PASSWORD)

const rid = () => randomBytes(16).toString('base64').replace(/[^A-Za-z0-9+/]/g, 'A').slice(0, 22);
const vec3 = (x = 0, y = 0, z = 0) => ({ __type__: 'cc.Vec3', x, y, z });
const vec2 = (x = 0, y = 0) => ({ __type__: 'cc.Vec2', x, y });
const color = (c) => ({ __type__: 'cc.Color', r: c[0], g: c[1], b: c[2], a: c.length > 3 ? c[3] : 255 });
const size = (w, h) => ({ __type__: 'cc.Size', width: w, height: h });
const ref = (r) => ({ __id__: r.__id__ });

// ---- the scene file -------------------------------------------------------------------------------
let arr;
let CANVAS = null;
const push = (o) => ({ __id__: (arr.push(o), arr.length - 1) });
const comp = (n, fields) => {
    const r = push({ __type__: fields.__type__, _name: '', _objFlags: 0, __editorExtras__: {}, node: ref(n), _enabled: true, __prefab: null, ...fields, _id: rid() });
    arr[n.__id__]._components.push(ref(r));
    return r;
};
function node (name, parent, x, y) {
    const r = push({
        __type__: 'cc.Node', _name: name, _objFlags: 0, __editorExtras__: {},
        _parent: parent ? ref(parent) : null, _children: [], _active: true, _components: [], _prefab: null,
        _lpos: vec3(x, y), _lrot: { __type__: 'cc.Quat', x: 0, y: 0, z: 0, w: 1 },
        _lscale: vec3(1, 1, 1), _mobility: 0, _layer: UI_2D, _euler: vec3(), _id: rid(),
    });
    if (parent) arr[parent.__id__]._children.push(ref(r));
    return r;
}
const uiTransform = (n, w, h, ax = 0, ay = 1) => comp(n, { __type__: 'cc.UITransform', _contentSize: size(w, h), _anchorPoint: vec2(ax, ay) });

const writers = {
    label (e) {
        const fontSize = e.fontSize ?? 22;
        const lineHeight = e.lineHeight ?? fontSize + 6;
        const n = node(e.name, CANVAS, e.x, e.y);
        uiTransform(n, e.w ?? 360, e.h ?? lineHeight, e.ax ?? 0, e.ay ?? 1);
        comp(n, {
            __type__: 'cc.Label',
            _customMaterial: null, _srcBlendFactor: 2, _dstBlendFactor: 4, _color: color(e.color || [240, 240, 240]),
            _string: e.text,
            _horizontalAlign: e.alignH ?? 0, _verticalAlign: e.alignV ?? 0,
            _actualFontSize: fontSize, _fontSize: fontSize,
            _fontFamily: e.fontFamily ?? 'Arial', _lineHeight: lineHeight,
            _overflow: e.overflow ?? 0, _enableWrapText: e.wrap ?? true,
            _font: e.bitmapFont ? { __uuid__: e.bitmapFont, __expectedType__: 'cc.BitmapFont' } : null,
            _isSystemFontUsed: !e.bitmapFont, _spacingX: 0,
            _isItalic: !!e.italic, _isBold: !!e.bold,
            _isUnderline: !!e.underline, _underlineHeight: 2,
            _cacheMode: e.cacheMode ?? 0,
            _enableOutline: !!e.outline, _outlineColor: color(e.outline?.color || [0, 0, 0]), _outlineWidth: e.outline?.width ?? 2,
            _enableShadow: !!e.shadow, _shadowColor: color(e.shadow?.color || [0, 0, 0]),
            _shadowOffset: vec2(...(e.shadow?.offset || [2, 2])), _shadowBlur: e.shadow?.blur ?? 2,
            ...(e.direction != null ? { _direction: e.direction } : {}),
        });
    },
    box (e) {
        const n = node(e.name, CANVAS, e.x, e.y);
        uiTransform(n, e.w, e.h, 0, 1);
        comp(n, {
            __type__: 'cc.Sprite',
            _customMaterial: null, _srcBlendFactor: 2, _dstBlendFactor: 4, _color: color(e.color || [52, 56, 66]),
            _spriteFrame: { __uuid__: WHITE_SPRITE, __expectedType__: 'cc.SpriteFrame' },
            _type: 0, _fillType: 0, _sizeMode: 0, _fillCenter: vec2(), _fillStart: 0, _fillRange: 0,
            _isTrimmedMode: true, _useGrayscale: false, _atlas: null,
        });
    },
    rich (e) {
        const fontSize = e.fontSize ?? 22;
        const n = node(e.name, CANVAS, e.x, e.y);
        uiTransform(n, e.w ?? 430, e.lineHeight ?? fontSize + 6);
        comp(n, {
            __type__: 'cc.RichText',
            _customMaterial: null, _srcBlendFactor: 2, _dstBlendFactor: 4, _color: color([255, 255, 255]),
            _lineHeight: e.lineHeight ?? fontSize + 6, _string: e.text,
            _horizontalAlign: 0, _verticalAlign: 0, _fontSize: fontSize, _fontColor: color(e.color || [240, 240, 240]),
            _maxWidth: e.maxWidth ?? 0, _fontFamily: 'Arial', _font: null, _isSystemFontUsed: true,
            _userDefinedFont: null, _cacheMode: 0, _imageAtlas: null, _handleTouchEvent: true,
        });
    },
    editbox (e) {
        const n = node(e.name, CANVAS, e.x, e.y);
        uiTransform(n, e.w ?? 284, e.h ?? 32, 0, 1);
        const textLabel = comp(n, {
            __type__: 'cc.Label', _customMaterial: null, _srcBlendFactor: 2, _dstBlendFactor: 4, _color: color([240, 240, 240]),
            _string: e.text ?? '', _horizontalAlign: 0, _verticalAlign: 0, _actualFontSize: 22, _fontSize: 22,
            _fontFamily: 'Arial', _lineHeight: 26, _overflow: 1, _enableWrapText: true, _font: null, _isSystemFontUsed: true,
            _spacingX: 0, _isItalic: false, _isBold: false, _isUnderline: false, _underlineHeight: 2, _cacheMode: 0,
            _enableOutline: false, _outlineColor: color([0, 0, 0]), _outlineWidth: 2,
            _enableShadow: false, _shadowColor: color([0, 0, 0]), _shadowOffset: vec2(2, 2), _shadowBlur: 2,
        });
        const placeholderLabel = comp(n, {
            __type__: 'cc.Label', _customMaterial: null, _srcBlendFactor: 2, _dstBlendFactor: 4, _color: color([120, 120, 128]),
            _string: e.placeholder ?? '', _horizontalAlign: 0, _verticalAlign: 0, _actualFontSize: 22, _fontSize: 22,
            _fontFamily: 'Arial', _lineHeight: 26, _overflow: 1, _enableWrapText: true, _font: null, _isSystemFontUsed: true,
            _spacingX: 0, _isItalic: false, _isBold: false, _isUnderline: false, _underlineHeight: 2, _cacheMode: 0,
            _enableOutline: false, _outlineColor: color([0, 0, 0]), _outlineWidth: 2,
            _enableShadow: false, _shadowColor: color([0, 0, 0]), _shadowOffset: vec2(2, 2), _shadowBlur: 2,
        });
        comp(n, {
            __type__: 'cc.EditBox',
            _textLabel: ref(textLabel), _placeholderLabel: ref(placeholderLabel),
            _returnType: 0, _string: e.text ?? '', _tabIndex: 0, _backgroundImage: null,
            _inputFlag: INPUT_FLAG_DEFAULT, _inputMode: 0, _maxLength: 200,
            editingDidBegan: [], textChanged: [], editingDidEnded: [], editingReturn: [],
        });
    },
};

function writeScene () {
    arr = JSON.parse(JSON.stringify(TEMPLATE));
    // the asset keeps its uuid when the scene is already in the project: a scene that refers to it keeps finding it
    let uuid = randomUUID();
    try { uuid = JSON.parse(readFileSync(join(outDir, `${spec.name}.scene.meta`), 'utf8')).uuid || uuid; } catch { /* not there yet */ }
    const scene = arr.find((o) => o.__type__ === 'cc.Scene');
    arr[0]._name = spec.name;
    scene._name = spec.name;
    scene._id = uuid;
    // the Canvas node of the template: the node under the scene that holds the cc.Canvas; every node of the spec goes under it
    const canvasId = scene._children.map((c) => c.__id__).find((i) => arr[i]._components.some((c) => arr[c.__id__].__type__ === 'cc.Canvas'));
    if (canvasId === undefined) { throw new Error('the template scene has no Canvas node under its scene'); }
    CANVAS = { __id__: canvasId };
    const camera = arr.find((o) => o.__type__ === 'cc.Camera');
    if (camera) { camera._color = color(BACKGROUND); }

    const ids = new Set();
    const check = (o) => { if (ids.has(o._id)) { throw new Error(`${spec.name}: the id ${o._id} is there twice`); } ids.add(o._id); };
    for (const e of spec.nodes) {
        if (!writers[e.kind]) { throw new Error(`unknown kind ${e.kind}`); }
        writers[e.kind](e);
    }
    arr.forEach((o) => { if (o && o._id) { check(o); } });
    arr.forEach((o, i) => {
        const walk = (v, path) => {
            if (Array.isArray(v)) { v.forEach((x, k) => walk(x, `${path}[${k}]`)); } else if (v && typeof v === 'object') {
                if (Number.isInteger(v.__id__)) {
                    if (v.__id__ < 0 || v.__id__ >= arr.length) { throw new Error(`node ${i}: the reference ${path} points at nothing`); }
                    return;
                }
                for (const k of Object.keys(v)) { walk(v[k], `${path}.${k}`); }
            }
        };
        walk(o, `$[${i}]`);
        if (o.__type__ !== 'cc.Node') { return; }
        if (o._parent && !arr[o._parent.__id__]._children.some((c) => c.__id__ === i)) { throw new Error(`node ${i}: its parent does not list it`); }
        for (const c of o._components) { if (arr[c.__id__].node.__id__ !== i) { throw new Error(`node ${i}: a component does not point back at it`); } }
        for (const c of o._children) { if (arr[c.__id__]._parent.__id__ !== i) { throw new Error(`node ${i}: a child does not point back at it`); } }
    });
    mkdirSync(join(outDir, 'assets'), { recursive: true });
    writeFileSync(join(outDir, 'assets', `${spec.name}.scene`), JSON.stringify(arr, null, 2) + '\n');
    writeFileSync(join(outDir, 'assets', `${spec.name}.scene.meta`), JSON.stringify({
        ver: '1.1.50', importer: 'scene', imported: true, uuid, files: ['.json'], subMetas: {}, userData: {},
    }, null, 2) + '\n');
}

// ---- the runtime script: this function runs inside a preview page and builds the same nodes ----------------
// It is written as a function here and sent as its source, so that it is checked like any other code. In the page, the
// global `cc` is not complete: the classes come from cc.js.getClassByName. It returns what it built.
function buildInPage (SPEC) {
    const C = (n) => cc.js.getClassByName(n);
    const UITransform = C('cc.UITransform');
    const Label = C('cc.Label');
    const scene = cc.director.getScene();
    // UI nodes are only drawn under the Canvas node
    const Canvas = C('cc.Canvas');
    let canvas = scene.children.find((n) => n.getComponent(Canvas)) || scene.getChildByName('Canvas');
    const font = {};
    const col = (c) => new cc.Color(c[0], c[1], c[2], c.length > 3 ? c[3] : 255);
    const mk = (e, ax, ay) => {
        const n = new cc.Node(e.name);
        n.layer = canvas.layer;
        n.parent = canvas;
        n.setPosition(e.x, e.y, 0);
        n.addComponent(UITransform).setAnchorPoint(ax, ay);
        return n;
    };
    let built = 0;
    const run = () => {
        built = 0;
        for (const e of SPEC) {
            if (e.kind === 'label') {
                const fontSize = e.fontSize ?? 22;
                const n = mk(e, e.ax ?? 0, e.ay ?? 1);
                n.getComponent(UITransform).setContentSize(e.w ?? 360, e.h ?? (e.lineHeight ?? fontSize + 6));
                const l = n.addComponent(Label);
                if (e.bitmapFont) {
                    l.font = font[e.bitmapFont];                           // the fonts are loaded before anything is built
                } else {
                    l.useSystemFont = true;
                    l.fontFamily = e.fontFamily ?? 'Arial';
                }
                l.fontSize = fontSize;
                l.lineHeight = e.lineHeight ?? fontSize + 6;
                l.horizontalAlign = e.alignH ?? 0;
                l.verticalAlign = e.alignV ?? 0;
                l.enableWrapText = e.wrap ?? true;
                l.overflow = e.overflow ?? 0;
                l.cacheMode = e.cacheMode ?? 0;
                l.isBold = !!e.bold;
                l.isItalic = !!e.italic;
                l.isUnderline = !!e.underline;
                l.color = col(e.color || [240, 240, 240]);
                if (e.outline) { l.outlineColor = col(e.outline.color || [0, 0, 0]); l.outlineWidth = e.outline.width ?? 2; l.enableOutline = true; }
                if (e.shadow) {
                    l.shadowColor = col(e.shadow.color || [0, 0, 0]);
                    l.shadowOffset = new cc.Vec2(...(e.shadow.offset || [2, 2]));
                    l.shadowBlur = e.shadow.blur ?? 2;
                    l.enableShadow = true;
                }
                if (e.direction != null) { l.direction = e.direction; }
                l.string = e.text;
            } else if (e.kind === 'box') {
                const n = mk(e, 0, 1);
                n.getComponent(UITransform).setContentSize(e.w, e.h);
                const g = n.addComponent(C('cc.Graphics'));
                g.fillColor = col(e.color || [52, 56, 66]);
                g.rect(0, -e.h, e.w, e.h);
                g.fill();
            } else if (e.kind === 'rich') {
                const fontSize = e.fontSize ?? 22;
                const n = mk(e, 0, 1);
                n.getComponent(UITransform).setContentSize(e.w ?? 430, e.lineHeight ?? fontSize + 6);
                const rt = n.addComponent(C('cc.RichText'));
                rt.useSystemFont = true;
                rt.fontFamily = 'Arial';
                rt.fontSize = fontSize;
                rt.lineHeight = e.lineHeight ?? fontSize + 6;
                rt.maxWidth = e.maxWidth ?? 0;
                rt.horizontalAlign = 0;
                rt.verticalAlign = 0;
                rt.fontColor = col(e.color || [240, 240, 240]);
                rt.string = e.text;
            } else if (e.kind === 'editbox') {
                const n = mk(e, 0, 1);
                n.getComponent(UITransform).setContentSize(e.w ?? 284, e.h ?? 32);
                const eb = n.addComponent(C('cc.EditBox'));
                eb.maxLength = 200;
                // EditBox makes its two labels after it is enabled itself: they are tuned on the next tick, and the text
                // is given to it only then
                setTimeout(() => {
                    if (!eb.textLabel || !eb.placeholderLabel) { return; }
                    const fix = (lab, tint) => {
                        // EditBox puts the origin of a label at its own top edge: an anchor at the top left keeps the text in
                        lab.node.getComponent(UITransform).setAnchorPoint(0, 1);
                        lab.fontSize = 22; lab.lineHeight = 26; lab.useSystemFont = true; lab.fontFamily = 'Arial'; lab.color = tint;
                    };
                    fix(eb.textLabel, col([240, 240, 240]));
                    fix(eb.placeholderLabel, col([120, 120, 128]));
                    eb.placeholder = e.placeholder ?? '';
                    eb.string = e.text ?? '';
                }, 0);
            } else {
                throw new Error('unknown kind ' + e.kind);
            }
            built++;
        }
        window.__demo = { scene, canvas, built };
    };
    // what an earlier run of this script built is removed first, so that the page can be built again without a reload
    const old = canvas.getChildByName('zz-spec');
    if (old) { old.removeFromParent(); old.destroy(); }
    const root = new cc.Node('zz-spec');
    root.layer = canvas.layer;
    root.parent = canvas;
    canvas = root;
    // every node built below is a child of that one node
    const uuids = [...new Set(SPEC.filter((e) => e.kind === 'label' && e.bitmapFont).map((e) => e.bitmapFont))];
    let left = uuids.length;
    for (const uuid of uuids) {
        cc.assetManager.loadAny({ uuid }, (err, asset) => {
            if (err) { console.error('bitmap font ' + uuid + ' did not load', err); }
            font[uuid] = asset || null;
            if (--left === 0) { run(); }
        });
    }
    if (left === 0) { run(); }
    return built;
}

// ---- the web reference: the same layout, drawn by the browser --------------------------------------
// ?mode=dom is what the text should look like; ?mode=canvas draws every text with one fillText and the direction the
// canvas starts with. ?zoom=2 scales the page, for crisp screenshots. Where the engine breaks a line and where the
// browser breaks one are not the same thing: wrapped text is compared by its ink, not line by line.
function drawReference (SPEC) {
    const q = new URLSearchParams(location.search);
    const MODE = q.get('mode') || 'dom';
    const ZOOM = Number(q.get('zoom') || 1);
    const root = document.getElementById('root');
    root.style.width = PAGE.width + 'px';
    root.style.height = PAGE.height + 'px';
    root.style.transform = `scale(${ZOOM})`;
    document.body.style.width = PAGE.width * ZOOM + 'px';
    document.body.style.height = PAGE.height * ZOOM + 'px';
    const rgba = (c) => `rgba(${c[0]},${c[1]},${c[2]},${(c.length > 3 ? c[3] : 255) / 255})`;
    const canvas = document.createElement('canvas');
    canvas.width = PAGE.width; canvas.height = PAGE.height;
    if (MODE === 'canvas') { root.appendChild(canvas); }
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'top';
    for (const e of SPEC) {
        const left = PAGE.width / 2 + e.x - (e.ax ?? 0) * (e.w ?? (e.kind === 'label' ? 360 : 0));
        const top = PAGE.height / 2 - e.y - (1 - (e.ay ?? 1)) * (e.h ?? (e.kind === 'label' ? (e.lineHeight ?? (e.fontSize ?? 22) + 6) : 0));
        if (e.kind === 'box') {
            const d = document.createElement('div');
            Object.assign(d.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${e.w}px`, height: `${e.h}px`, background: rgba(e.color || [52, 56, 66]) });
            root.appendChild(d);
        } else if (e.kind === 'rich') {
            // the markup of a rich text is a thing of the engine: the reference shows the text without it
            const d = document.createElement('div');
            Object.assign(d.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, font: `${e.fontSize ?? 22}px/${e.lineHeight ?? (e.fontSize ?? 22) + 6}px Arial`, color: rgba(e.color || [240, 240, 240]) });
            d.textContent = e.text.replace(/<[^>]+>/g, '');
            root.appendChild(d);
        } else if (e.kind === 'editbox') {
            const d = document.createElement('div');
            Object.assign(d.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${e.w ?? 284}px`, height: `${e.h ?? 32}px`, background: rgba([52, 56, 66]), font: `22px/26px Arial`, color: rgba([240, 240, 240]) });
            d.textContent = e.text ?? '';
            root.appendChild(d);
        } else if (MODE === 'canvas') {
            const fontSize = e.fontSize ?? 22;
            ctx.font = `${e.bold ? 'bold ' : ''}${fontSize}px ${e.fontFamily ?? 'Arial'}`;
            ctx.fillStyle = rgba(e.color || [240, 240, 240]);
            const align = e.alignH === 2 ? 'right' : e.alignH === 1 ? 'center' : 'left';
            const x = align === 'right' ? left + (e.w ?? 360) : align === 'center' ? left + (e.w ?? 360) / 2 : left;
            ctx.textAlign = align;
            ctx.fillText(e.text, x, top + ((e.h ?? fontSize + 6) - fontSize) * ((e.alignV ?? 0) / 2));
        } else {
            const fontSize = e.fontSize ?? 22;
            const d = document.createElement('div');
            Object.assign(d.style, {
                position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${e.w ?? 360}px`, height: `${e.h ?? fontSize + 6}px`,
                font: `${e.italic ? 'italic ' : ''}${e.bold ? 'bold ' : ''}${fontSize}px/${e.lineHeight ?? fontSize + 6}px ${e.fontFamily ?? 'Arial'}`,
                color: rgba(e.color || [240, 240, 240]), whiteSpace: e.wrap === false ? 'nowrap' : 'pre-wrap',
                textAlign: e.alignH === 2 ? 'right' : e.alignH === 1 ? 'center' : 'left',
                display: 'flex', alignItems: e.alignV === 2 ? 'flex-end' : e.alignV === 1 ? 'center' : 'flex-start',
                textDecoration: e.underline ? 'underline' : 'none',
            });
            if (e.outline) { d.style.webkitTextStroke = `${e.outline.width ?? 2}px ${rgba(e.outline.color || [0, 0, 0])}`; }
            if (e.shadow) { const o = e.shadow.offset || [2, 2]; d.style.textShadow = `${o[0]}px ${-o[1]}px ${(e.shadow.blur ?? 2) * 2}px ${rgba(e.shadow.color || [0, 0, 0])}`; }
            d.textContent = e.text;
            root.appendChild(d);
        }
    }
    window.__referenceReady = true;
}

// ---- write it all ---------------------------------------------------------------------------------
mkdirSync(join(outDir, 'demo-output'), { recursive: true });
writeScene();
writeFileSync(join(outDir, 'demo-output', `${spec.name}.runtime.js`), `(${buildInPage.toString()})(${JSON.stringify(spec.nodes)})\n`);
writeFileSync(join(outDir, 'demo-output', `${spec.name}.reference.html`), `<!doctype html>
<html><head><meta charset="utf-8"><title>${spec.name}</title>
<style>html, body { margin: 0; background: rgb(${BACKGROUND.join(',')}); overflow: hidden; }
#root { position: relative; transform-origin: 0 0; overflow: hidden; background: rgb(${BACKGROUND.join(',')}); }</style>
</head><body><div id="root"></div>
<script>const PAGE = { width: ${spec.width ?? 1280}, height: ${spec.height ?? 720} };
(${drawReference.toString()})(${JSON.stringify(spec.nodes)});
</script>
</body></html>
`);
console.log(`${spec.name}: ${arr.length} objects in the scene, ${spec.nodes.length} nodes for the runtime script; scene in ${join(outDir, 'assets')}, the rest in ${join(outDir, 'demo-output')}`);
