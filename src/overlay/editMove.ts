/**
 * Moving a layer the way a design tool does, as it runs in the browser:
 * spliced into `EDIT_SCRIPT`'s closure after the tools.
 *
 * **A dragged layer lifts.** A copy of it, drawn in the overlay with the
 * page's computed look written onto every node, follows the pointer, and
 * the layer itself stays dimmed where it was until the drop. The copy lives
 * in the overlay's shadow root, so it is never under the pointer for the
 * page and never in the way of finding where the drop goes.
 *
 * **Two ways to drop.** A layer in the layout is dropped into the layout,
 * before or after another layer, as it always was; one placed freely
 * (position: absolute) is dropped freely. Holding Cmd (Ctrl elsewhere)
 * while dragging swaps the two, as Figma does with auto layout: a layout
 * layer is placed freely where it is let go, and a free one goes back into
 * the layout. A free drop outside the layer's own container goes into the
 * container under the pointer, which is how a card is taken out of one
 * phone screen and left beside it, or put into another.
 *
 * **A move keeps the look, when asked.** A component often gets its look
 * from where it is: a rule like `.screen-a .card`, or a variable set on the
 * screen. Moved somewhere else, it can change. After a drop into a new
 * parent, its look before and after is compared, layer by layer, over the
 * properties that make up a look (not its size or its place, which a new
 * parent is meant to change), and if anything changed the panel asks
 * whether to keep it. Keeping it writes, in one step of the history, the
 * variables that differ onto the moved layer first, and then, on each
 * layer whose look still differs, what it was.
 *
 * Raw strings, like the other chunks: no backticks, and no dollar sign
 * followed by a brace.
 */
export const EDIT_MOVE = String.raw`
  /* --- moving: lifting the layer --------------------------------------- */

  /* The lifted copy: { el, box, before, rect, z }, or null. */
  var lift = null;
  /* A tree with more nodes than this lifts as an outline, not a copy. */
  var LIFT_MOST = 400;

  function freeKey(event) {
    return !!(event && (event.metaKey || event.ctrlKey));
  }

  /* Every computed property of from, as the style attribute of to. */
  function inlineLook(from, to) {
    var cs = window.getComputedStyle(from);
    var text = "";
    for (var i = 0; i < cs.length; i++) {
      var p = cs[i];
      if (p.indexOf("--") === 0) continue;
      text += p + ":" + cs.getPropertyValue(p) + ";";
    }
    to.setAttribute("style", text);
  }

  function liftCopy(src) {
    var all = src.querySelectorAll("*");
    if (all.length > LIFT_MOST || !src.cloneNode) return el("div", "ed-lift-outline");
    var copy = src.cloneNode(true);
    var copies = copy.querySelectorAll("*");
    inlineLook(src, copy);
    for (var i = 0; i < all.length && i < copies.length; i++) inlineLook(all[i], copies[i]);
    // What would run, load or be found by the page's own queries goes.
    Array.prototype.slice.call(copy.querySelectorAll("script, iframe, object, embed")).forEach(function (n) {
      n.remove();
    });
    [copy].concat(Array.prototype.slice.call(copy.querySelectorAll("*"))).forEach(function (n) {
      n.removeAttribute("id");
      n.removeAttribute(ATTR);
    });
    copy.style.setProperty("position", "static");
    copy.style.setProperty("margin", "0");
    copy.style.setProperty("translate", "none");
    copy.style.setProperty("opacity", "1");
    copy.style.setProperty("pointer-events", "none");
    return copy;
  }

  /* Lifts target: a copy follows the pointer. A copy from Insert leaves its original undimmed. */
  function startLift(target, undimmed) {
    if (lift && lift.el === target) return;
    endLift();
    var r = target.getBoundingClientRect();
    var box = el("div", "ed-lift");
    var copy = liftCopy(target);
    box.appendChild(copy);
    var h = toHost(r);
    // The copy is laid out in CSS pixels; zoom turns them into the screen
    // size the layer has, pinch zoom and a scaled phone frame included.
    var cssWidth = target.offsetWidth || r.width / zoomOf(target);
    if (copy.className === "ed-lift-outline") {
      copy.style.width = h.width + "px";
      copy.style.height = h.height + "px";
    } else copy.style.setProperty("zoom", String(cssWidth ? h.width / cssWidth : 1));
    // Under the drop line, so where it will land stays in sight.
    ui.layer.insertBefore(box, ui.dropLine);
    var before = target.getAttribute("style");
    if (!undimmed) {
      quiet(function () {
        target.style.setProperty("opacity", "0.3");
      });
    }
    lift = { el: target, box: box, before: before, rect: h, undimmed: !!undimmed };
    moveLift(0, 0);
  }

  function moveLift(dx, dy) {
    if (!lift) return;
    // A pointer's travel in a framed screen, as the overlay sees it.
    var scale = child ? toHost({ left: 0, top: 0, width: 100, height: 0 }).width / 100 : 1;
    lift.box.style.left = lift.rect.left + dx * scale + "px";
    lift.box.style.top = lift.rect.top + dy * scale + "px";
  }

  /* The lifted copy centred on a point in the overlay's window. */
  function liftAt(x, y) {
    if (!lift) return;
    lift.box.style.left = x - lift.rect.width / 2 + "px";
    lift.box.style.top = y - lift.rect.height / 2 + "px";
  }

  /* Puts the dimmed layer back as it was; the copy goes. */
  function endLift() {
    if (!lift) return;
    var l = lift;
    lift = null;
    l.box.remove();
    if (l.undimmed) return;
    quiet(function () {
      if (l.before === null) l.el.removeAttribute("style");
      else l.el.setAttribute("style", l.before);
    });
  }

  /* Takes back the in-place preview of a free drag. */
  function endFreePreview() {
    if (!freeDrag || !press) return;
    var target = press.el;
    var restore = freeDrag.before;
    quiet(function () {
      if (restore === null) target.style.removeProperty("translate");
      else target.style.setProperty("translate", restore);
    });
    freeDrag = null;
    showGuides(null);
  }

  /* --- moving: where a free drop goes ---------------------------------- */

  function inRect(r, x, y) {
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  /*
   * The container a free drop at (x, y) goes into, or null to stay in the
   * one it is in. It stays while the pointer is over its own parent, so a
   * card nudged across its screen is not pulled into a neighbour. Out of
   * it, the drop goes into the innermost container under the pointer big
   * enough to hold it, and the page itself when there is none.
   */
  function freeHostAt(x, y, target) {
    var parent = target.parentElement;
    if (parent && !isRoot(parent) && inRect(parent.getBoundingClientRect(), x, y)) return null;
    var r = target.getBoundingClientRect();
    var host = hostUnder(x, y, r.width, r.height, target);
    return host === parent ? null : host;
  }

  /*
   * The innermost container under (x, y) that something width by height
   * fits in, and the page itself when there is none; never inside skip.
   */
  function hostUnder(x, y, width, height, skip) {
    for (var n = elementOf(elementAtPoint(x, y)); n && n !== document.documentElement; n = n.parentElement) {
      // Over the dimmed layer itself: what holds it is what counts.
      if (skip && skip.contains(n)) continue;
      if (RAW[n.tagName] || stampOf(n) === null || whyNot(n)) continue;
      if (n === document.body) return n;
      if (!CONTAINER[n.tagName]) continue;
      var b = n.getBoundingClientRect();
      if (b.width >= width && b.height >= height) return n;
    }
    return null;
  }

  /* --- moving: the drag ------------------------------------------------ */

  /*
   * One step of a drag at (x, y). Free or into the layout, from where the
   * layer is now and whether Cmd is held; a free layer that stays in its
   * container is moved in place, as before; anything else lifts.
   */
  function dragTo(x, y, swap) {
    var target = press.el;
    press.lx = x;
    press.ly = y;
    press.swap = swap;
    var free = positioned(target) !== swap;
    var host = free ? freeHostAt(x, y, target) : null;
    press.free = free;
    press.host = host;
    if (free && !host && positioned(target)) {
      endLift();
      drop = null;
      if (!freeDrag) freeDrag = { before: target.style.getPropertyValue("translate") || null, shown: { x: 0, y: 0 } };
      var z = zoomOf(target);
      previewFree(target, x - press.x - freeDrag.shown.x * z, y - press.y - freeDrag.shown.y * z);
      draw();
      return;
    }
    endFreePreview();
    startLift(target);
    moveLift(x - press.x, y - press.y);
    drop = free ? null : dropAt(x, y, target);
    ui.status.textContent = dragHint();
    draw();
  }

  /* The screen point the lifted copy's top-left corner is at now. */
  function liftSpot() {
    var r = press.el.getBoundingClientRect();
    return { x: r.left + (press.lx - press.x), y: r.top + (press.ly - press.y) };
  }

  /* A step that sets props on target where it is now, for a group. */
  function inlineStep(target, props, what) {
    return function (next, stop) {
      var list = typeof props === "function" ? props() : props;
      if (!list || !list.length) return next();
      applyInlineProps(typeof target === "function" ? target() : target, list, what, next, stop);
    };
  }

  /* Out of the layout, at the screen point (x, y), with the width it has now. */
  function freeProps(target, x, y, width) {
    var at = cssSpot(target, x, y);
    return [
      ["position", "absolute"],
      ["left", Math.round(at.left) + "px"],
      ["top", Math.round(at.top) + "px"],
      ["width", Math.round(width) + "px"],
    ];
  }

  /* Back into the layout: the position comes off where it was set, if it can. */
  function layoutProps(target) {
    var win = winning(target, "position");
    var own = !win || win.kind === "inline";
    return own
      ? [["position", ""], ["left", ""], ["top", ""], ["translate", ""]]
      : [["position", "static"], ["left", "auto"], ["top", "auto"]];
  }

  /* A step that makes host something a free layer is placed against. */
  function holderStep(host) {
    return function (next, stop) {
      var pos = window.getComputedStyle(host).position;
      if (host === document.body || (pos && pos !== "static")) return next();
      applyInlineProps(host, [["position", "relative"]], "position", next, stop);
    };
  }

  /*
   * The end of a drag: where it goes, as one step of the history, then the
   * question of its look if it changed parent. The copy cases (Alt held at
   * the press) do the same with a copy left where it was.
   */
  function finishDrag() {
    var target = press.el;
    var copying = press.copy;
    var free = press.free;
    var host = press.host;
    var spot = lift ? liftSpot() : null;
    var width = cssLength(target, "width", target.getBoundingClientRect().width);
    var cell = drop && drop.place === "cell" ? drop.cell : null;
    var into = drop;
    endLift();
    // The in-place free drag: as before.
    if (freeDrag) {
      if (!copying) return finishFree(target);
      var shown = freeDrag.shown;
      var placed = freePlace(target, shown.x * zoomOf(target), shown.y * zoomOf(target));
      endFreePreview();
      pasted = [];
      return runGroup([
        function (next, stop) {
          copyTo(target, target, "after", function () {
            next();
          }, stop);
        },
        inlineStep(function () {
          return pasted[0];
        }, [["left", placed.left + "px"], ["top", placed.top + "px"]], "position"),
      ], "copy of " + label(target), function () {
        if (pasted[0]) selectMany([pasted[0]]);
      });
    }
    if (cell && !copying) {
      return styleChange(target, [["grid-column", String(cell.col)], ["grid-row", String(cell.row)]], "grid placement");
    }
    var look = lookOf(target);
    var from = target.parentElement;
    var moved = function () {
      return copying ? pasted[0] : target;
    };
    var steps = [];
    if (free && spot) {
      if (host) steps.push(holderStep(host));
      if (copying) {
        pasted = [];
        steps.push(function (next, stop) {
          copyTo(target, host || target, host ? "inside" : "after", function () {
            next();
          }, stop);
        });
      } else if (host) {
        steps.push(function (next, stop) {
          move(target, host, "inside", next, stop);
        });
      }
      steps.push(inlineStep(moved, function () {
        return freeProps(moved(), spot.x, spot.y, width);
      }, "position"));
    } else if (!free && into && into.place !== "cell") {
      if (copying) {
        pasted = [];
        steps.push(function (next, stop) {
          copyTo(target, into.target, into.place, function () {
            next();
          }, stop);
        });
      } else {
        steps.push(function (next, stop) {
          move(target, into.target, into.place, next, stop);
        });
      }
      if (positioned(target)) {
        steps.push(inlineStep(moved, function () {
          return layoutProps(moved());
        }, "position"));
      }
    }
    if (!steps.length) return;
    var name = label(target);
    runGroup(steps, (copying ? "copy of " : "move of ") + name, function () {
      var now = moved();
      if (!now || !now.isConnected) return;
      selectMany([now]);
      if (now.parentElement !== from) offerLook(now, look);
      refresh();
    });
  }

  /* What the bar says while a drag is on. */
  function dragHint() {
    var swapKey = MAC ? "⌘" : "Ctrl";
    if (!press) return "";
    if (press.free) {
      var where = press.host ? "Drop to place it freely in " + label(press.host) + "." : "Drop to place it here, out of the layout.";
      return where + " Let go of " + swapKey + " to put it in the layout.";
    }
    var place = drop && drop.place === "cell"
      ? "Drop to place it in column " + drop.cell.col + ", row " + drop.cell.row + "."
      : drop && drop.place === "inside"
      ? "Drop to put it inside " + label(drop.target) + "."
      : drop
      ? "Drop to put it " + drop.place + " " + label(drop.target) +
        (drop.target.parentElement !== press.el.parentElement ? ", in " + label(drop.target.parentElement) : "") + "."
      : "Drag over where it should go.";
    return place + " Hold " + swapKey + " to place it freely.";
  }

  /* --- moving: keeping the look ---------------------------------------- */

  /* What makes up a layer's look: not its size or place, which a new parent may change. */
  var LOOK = [
    "color", "background-color", "background-image", "font-family", "font-size", "font-weight", "font-style",
    "line-height", "letter-spacing", "text-align", "text-transform", "text-decoration-line",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
    "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
    "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
    "padding-top", "padding-right", "padding-bottom", "padding-left",
    "box-shadow", "opacity", "display", "flex-direction", "align-items", "justify-content", "row-gap", "column-gap",
    "fill", "stroke",
  ];
  var LOOK_MOST = 200;

  /* The layers of root that can be written to, root first. */
  function lookLayers(root) {
    var out = [root];
    var all = root.querySelectorAll("*");
    for (var i = 0; i < all.length && out.length < LOOK_MOST; i++) {
      if (!RAW[all[i].tagName] && stampOf(all[i]) !== null) out.push(all[i]);
    }
    return out;
  }

  function customProps(n) {
    var cs = window.getComputedStyle(n);
    var out = {};
    for (var i = 0; i < cs.length; i++) {
      if (cs[i].indexOf("--") === 0) out[cs[i]] = cs.getPropertyValue(cs[i]).trim();
    }
    return out;
  }

  function lookOf(root) {
    return {
      vars: customProps(root),
      layers: lookLayers(root).map(function (n) {
        var cs = window.getComputedStyle(n);
        var o = {};
        LOOK.forEach(function (p) {
          o[p] = cs.getPropertyValue(p);
        });
        return o;
      }),
    };
  }

  /* The variables root had that it no longer has, or has differently. */
  function varsLost(root, look) {
    var now = customProps(root);
    var out = [];
    for (var name in look.vars) {
      if (look.vars[name] !== "" && now[name] !== look.vars[name]) out.push([name, look.vars[name]]);
    }
    return out;
  }

  /* What one layer had that it has lost, as declarations to write back. */
  function lostOn(layer, was) {
    var cs = window.getComputedStyle(layer);
    var lost = {};
    LOOK.forEach(function (p) {
      if (cs.getPropertyValue(p) !== was[p]) lost[p] = was[p];
    });
    // A side with no border has no colour or style worth writing.
    ["top", "right", "bottom", "left"].forEach(function (side) {
      if (parseFloat(was["border-" + side + "-width"]) === 0 || was["border-" + side + "-style"] === "none") {
        delete lost["border-" + side + "-color"];
        delete lost["border-" + side + "-style"];
        if (parseFloat(cs.getPropertyValue("border-" + side + "-width")) === 0 || cs.getPropertyValue("border-" + side + "-style") === "none") {
          delete lost["border-" + side + "-width"];
        }
      }
    });
    return shorthand(lost, was);
  }

  /* Four sides the same, written once: padding: 18px rather than four. */
  var SIDES = [
    ["padding", ["padding-top", "padding-right", "padding-bottom", "padding-left"]],
    ["border-width", ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]],
    ["border-style", ["border-top-style", "border-right-style", "border-bottom-style", "border-left-style"]],
    ["border-color", ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"]],
    ["border-radius", ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"]],
  ];

  function shorthand(lost, was) {
    var out = [];
    var done = {};
    SIDES.forEach(function (s) {
      var four = s[1];
      var hits = four.filter(function (p) {
        return p in lost;
      });
      if (!hits.length) return;
      var same = four.every(function (p) {
        return was[p] === was[four[0]];
      });
      if (same) {
        out.push([s[0], tidy(was[four[0]])]);
        four.forEach(function (p) {
          done[p] = 1;
        });
      }
    });
    for (var p in lost) if (!done[p]) out.push([p, tidy(lost[p])]);
    return out;
  }

  function tidy(value) {
    return /^rgba?\(/.test(value) ? toHex(value) : value;
  }

  /* Per layer, the look it had that it has lost: [{ el, props }]. */
  function looksLost(root, look) {
    var layers = lookLayers(root);
    var out = [];
    for (var i = 0; i < layers.length && i < look.layers.length; i++) {
      var props = lostOn(layers[i], look.layers[i]);
      if (props.length) out.push({ el: layers[i], props: props });
    }
    return out;
  }

  function offerLook(root, look) {
    var lost = looksLost(root, look);
    if (!lost.length) return;
    // A component is the same wherever it is put, as in Figma: no question.
    if (isMain(root) || isInstance(root)) return keepComponentLook(root, look);
    var count = 0;
    lost.forEach(function (l) {
      count += l.props.length;
    });
    var name = label(root);
    currentSec = "top";
    ask = {
      sec: "top",
      text: name + " looks different in " + label(root.parentElement) + ": " + count + (count === 1 ? " style" : " styles") +
        " on " + lost.length + (lost.length === 1 ? " layer" : " layers") + " came from where it was.",
      choices: [{ label: "Keep its look", run: function () { keepLook(root, look); } }],
    };
    message = name + " looks different here. The panel asks whether to keep its look.";
  }

  /*
   * Writes back the look root had: the variables it lost onto root first,
   * since one variable often accounts for a dozen colours, then what still
   * differs, on each layer itself. One step of the history.
   */
  function keepLook(root, look) {
    ask = null;
    var steps = [];
    var vars = varsLost(root, look);
    if (vars.length) steps.push(inlineStep(root, vars, "variables"));
    // Layer by layer, outermost first, each measured once those above it
    // are written: a colour a child had only by inheriting it comes back
    // with its parent's, and is not written again.
    steps.push(function (next, stop) {
      var layers = lookLayers(root);
      var i = 0;
      function one() {
        while (i < layers.length && i < look.layers.length) {
          var layer = layers[i];
          var props = lostOn(layer, look.layers[i]);
          i++;
          if (props.length) return applyInlineProps(layer, props, "look", one, stop);
        }
        next();
      }
      one();
    });
    runGroup(steps, "keeping the look of " + label(root), function () {
      message = "Kept the look " + label(root) + " had where it was.";
      refresh();
    });
  }
`;
