// Snow overlay for the page: a canvas port of RentecSnow
// (https://github.com/RentecDerek/RentecSnow). The simulation follows its src/sim.rs and the
// drawing its src/render.rs and src/sprites.rs. Page elements take the place of windows:
// snow settles on their top edges and on the bottom of the viewport.

const BIN = 4
const MARGIN = 80
const REPOSE = 0.7
const GROWTH = 0.1
const LEDGE_CHANCE = 0.12
const GROUND_CHANCE = 0.6
const DEBRIS_MAX = 700
const CLUMP_AREA = 16
const SETTLE_TIME = 1.8
const BARE_MELT_TIME = 4
const MAX_STEP = 0.05
const PILE_REDRAW = 0.25
const FEATHER = 1.6
const SHADE_DEPTH = 14
const GROUND = 0
const TAU = Math.PI * 2

const SOFT = 0
const DOT = 1
const BOKEH = 2
const CRYSTAL = 3
const CRYSTAL_SHAPES = 3
const GLINT = CRYSTAL + CRYSTAL_SHAPES

const DEFAULTS = {
  intensity: 3,
  sizeMin: 2,
  sizeMax: 5,
  speedMin: 30,
  speedMax: 80,
  drift: 20,
  maxOpacity: 1,
  wind: 0,
  gusts: 1,
  turbulence: 1,
  depth: 1,
  crystals: true,
  color: "#ffffff",
  // Used instead of `color` while the page background is light, where white snow would vanish.
  colorOnLight: "#9ab6dc",
  pileHeight: 12,
  meltTime: 300,
  // CSS selector of the elements snow can settle on. Empty turns ledges off.
  ledges: "",
  // CSS selector of the element whose background decides between `color` and `colorOnLight`.
  theme: "body",
  cursor: true,
  cursorRadius: 80,
  // Most frames to draw per second. 0 follows the display.
  fps: 60,
  zIndex: 50,
}

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value
}

function lerp(a, b, t) {
  return a + (b - a) * t
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function sanitize(cfg) {
  const number = (key, lo, hi) => {
    const value = Number(cfg[key])
    cfg[key] = clamp(Number.isFinite(value) ? value : DEFAULTS[key], lo, hi)
  }
  number("intensity", 1, 10)
  number("sizeMin", 0.3, 200)
  number("sizeMax", 0.3, 200)
  number("speedMin", 1, 5000)
  number("speedMax", 1, 5000)
  number("drift", 0, 1000)
  number("maxOpacity", 0, 1)
  number("wind", -2000, 2000)
  number("gusts", 0, 10)
  number("turbulence", 0, 10)
  number("depth", 0, 1)
  number("pileHeight", 0, 200)
  number("meltTime", 1, 86400)
  number("cursorRadius", 10, 1000)
  number("fps", 0, 1000)
  if (cfg.sizeMin > cfg.sizeMax) [cfg.sizeMin, cfg.sizeMax] = [cfg.sizeMax, cfg.sizeMin]
  if (cfg.speedMin > cfg.speedMax) [cfg.speedMin, cfg.speedMax] = [cfg.speedMax, cfg.speedMin]
  return cfg
}

function parseColor(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim())
  const value = match ? parseInt(match[1], 16) : 0xffffff
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

class Rng {
  constructor(seed) {
    this.state = seed >>> 0
  }

  // Uniform in [0, 1).
  unit() {
    let t = (this.state = (this.state + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  range(lo, hi) {
    return lo + (hi - lo) * this.unit()
  }

  chance(p) {
    return this.unit() < p
  }

  index(length) {
    return Math.min(Math.floor(this.unit() * length), Math.max(length - 1, 0))
  }
}

function lattice(x, y, z) {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f)
  h ^= h >>> 13
  h = Math.imul(h, 0x5bd1e995)
  h ^= h >>> 15
  return (h & 0x00ffffff) / 8388607.5 - 1
}

// Smooth value noise in [-1, 1].
function noise3(x, y, z) {
  const xf = Math.floor(x)
  const yf = Math.floor(y)
  const zf = Math.floor(z)
  const xi = xf | 0
  const yi = yf | 0
  const zi = zf | 0
  const xj = (xi + 1) | 0
  const yj = (yi + 1) | 0
  const zj = (zi + 1) | 0
  let u = x - xf
  let v = y - yf
  let w = z - zf
  u = u * u * (3 - 2 * u)
  v = v * v * (3 - 2 * v)
  w = w * w * (3 - 2 * w)

  const near = lerp(
    lerp(lattice(xi, yi, zi), lattice(xj, yi, zi), u),
    lerp(lattice(xi, yj, zi), lattice(xj, yj, zi), u),
    v,
  )
  const far = lerp(
    lerp(lattice(xi, yi, zj), lattice(xj, yi, zj), u),
    lerp(lattice(xi, yj, zj), lattice(xj, yj, zj), u),
    v,
  )
  return lerp(near, far, w)
}

// The air the flakes fall through: a steady breeze, slow gusts that sweep across the page,
// and small eddies. The result lands in windX and windY.
let windX = 0
let windY = 0

function sampleWind(cfg, x, y, t) {
  let wx = cfg.wind
  let wy = 0

  if (cfg.gusts > 0) {
    let gust = noise3(t * 0.11, x * 0.0005 - t * 0.07, 3.7)
    gust *= Math.abs(gust)
    const swell = noise3(t * 0.031, 9.1, 4.3)
    wx += (gust * 90 + swell * 18) * cfg.gusts
    wy -= Math.abs(gust) * 12 * cfg.gusts
  }

  if (cfg.turbulence > 0) {
    const sx = x / 260
    const sy = y / 260
    const st = t * 0.22
    wx += noise3(sx, sy, st) * 26 * cfg.turbulence
    wy += noise3(sx + 31.7, sy + 11.3, st + 5) * 16 * cfg.turbulence
  }

  windX = wx
  windY = wy
}

const DEPOSIT_KERNEL = [0.06, 0.12, 0.2, 0.24, 0.2, 0.12, 0.06]
const NOTHING = []

// Snow resting on a ledge, stored as a row of column heights.
class Pile {
  constructor(key, x, y, width, maxHeight, seed) {
    const count = Math.max(Math.ceil(width / BIN), 1)
    this.key = key
    this.x = x
    this.y = y
    this.width = width
    this.bins = new Float32Array(count)
    // Columns that are visible and can hold snow.
    this.open = new Uint8Array(count).fill(1)
    this.maxHeight = maxHeight
    // False while the element is scrolled out of view or hidden.
    this.present = true
    // Scrolled out of view, where snow keeps building up unseen.
    this.offscreen = false
    this.reveal = 1
    this.drift = 0
    this.shed = 0
    this.seed = seed
    this.lumps = null
    this.lumpsAt = 0
    this.alive = 0
    // Drawing state: the pile is rasterized into its own small canvas when it changes.
    this.dirty = true
    this.blank = true
    this.drawnAt = -1
    this.canvas = null
    this.context = null
    this.image = null
  }

  setExposed(start, end) {
    const open = this.open
    for (let i = 0; i < open.length; i++) {
      const center = this.x + (i + 0.5) * BIN
      const value = center >= start && center < end ? 1 : 0
      if (open[i] !== value) {
        open[i] = value
        this.dirty = true
      }
    }
  }

  resize(width) {
    const count = Math.max(Math.ceil(width / BIN), 1)
    if (count !== this.bins.length) {
      const bins = new Float32Array(count)
      bins.set(this.bins.subarray(0, Math.min(count, this.bins.length)))
      const open = new Uint8Array(count).fill(1)
      open.set(this.open.subarray(0, Math.min(count, this.open.length)))
      this.bins = bins
      this.open = open
    }
    this.width = width
    this.dirty = true
  }

  binAt(x) {
    const i = Math.floor((x - this.x) / BIN)
    return i >= 0 && i < this.bins.length ? i : -1
  }

  isOpenAt(x) {
    const i = this.binAt(x)
    return i >= 0 && this.open[i] === 1
  }

  // The ground ends at the viewport edges, which hold the snow in like walls. An element's
  // ledge ends in a drop.
  walled() {
    return this.key === GROUND
  }

  sample(i) {
    const bins = this.bins
    if (this.key === GROUND) return bins[clamp(i, 0, bins.length - 1)]
    return i >= 0 && i < bins.length ? bins[i] : 0
  }

  // Height of the snow surface above the ledge at `x`.
  heightAt(x) {
    const pos = (x - this.x) / BIN - 0.5
    const i = Math.floor(pos)
    return lerp(this.sample(i), this.sample(i + 1), pos - i)
  }

  isEmpty() {
    const bins = this.bins
    for (let i = 0; i < bins.length; i++) {
      if (bins[i] >= 0.05) return false
    }
    return true
  }

  clear() {
    this.bins.fill(0)
    this.dirty = true
  }

  // Adds `area` square pixels of snow around `x`.
  deposit(x, area) {
    if (this.maxHeight <= 0) return
    const center = this.binAt(x)
    if (center < 0) return
    const bins = this.bins
    for (let k = 0; k < DEPOSIT_KERNEL.length; k++) {
      const i = center + k - 3
      if (i < 0 || i >= bins.length || !this.open[i]) continue
      const room = Math.max(1 - bins[i] / this.maxHeight, 0)
      bins[i] = Math.min(bins[i] + ((area * DEPOSIT_KERNEL[k]) / BIN) * room, this.maxHeight)
    }
    // A fresh bump is local, so it counts for more than its share of the average.
    this.drift += 0.05
  }

  // Grows, melts and settles the pile. Returns the x positions where a clump slid off an end.
  update(dt, time, growth, meltTime) {
    const bins = this.bins
    const open = this.open
    const count = bins.length
    let before = 0
    for (let i = 0; i < count; i++) before += bins[i]

    const growing = this.maxHeight > 0 && growth > 0
    if (growing && (!this.lumps || this.lumps.length !== count || time - this.lumpsAt > 2)) {
      // Uneven growth keeps the surface from looking ruled. The pattern drifts slowly, so
      // it is only worked out again every couple of seconds.
      this.lumps = new Float32Array(count)
      this.lumpsAt = time
      for (let i = 0; i < count; i++) {
        this.lumps[i] = noise3((i * BIN) / 70 + this.seed, time * 0.02, this.seed * 0.37)
      }
    }
    for (let i = 0; i < count; i++) {
      if (!open[i]) {
        bins[i] *= Math.max(1 - dt * 6, 0)
        continue
      }
      const h = bins[i]
      let grow = 0
      if (growing) {
        grow = growth * (1 + 0.4 * this.lumps[i]) * Math.max(1 - h / this.maxHeight, 0)
      }
      bins[i] = Math.max(h + (grow - h / meltTime - 0.004) * dt, 0)
    }

    let slid = NOTHING
    const maxStep = REPOSE * BIN
    const slide = Math.min(dt * 10, 0.5)
    const smooth = Math.min(dt * 0.12, 0.2)
    const walled = this.walled()

    // An edge sits between column `edge - 1` and column `edge`. Columns that are closed or
    // outside the pile are a drop: snow pushed there falls off, unless a wall holds it.
    const settle = edge => {
      const left = edge > 0 && open[edge - 1] ? edge - 1 : -1
      const right = edge < count && open[edge] ? edge : -1
      if (left >= 0 && right >= 0) {
        const diff = bins[left] - bins[right]
        let flow = diff * smooth
        if (Math.abs(diff) > maxStep) {
          flow += (Math.abs(diff) - maxStep) * 0.5 * slide * Math.sign(diff)
        }
        bins[left] -= flow
        bins[right] += flow
      } else if (left >= 0 || right >= 0) {
        const i = left >= 0 ? left : right
        if (walled || bins[i] <= maxStep) return
        const flow = (bins[i] - maxStep) * 0.5 * slide
        bins[i] -= flow
        this.shed += flow * BIN
        if (this.shed >= CLUMP_AREA) {
          this.shed -= CLUMP_AREA
          if (slid === NOTHING) slid = []
          slid.push(this.x + edge * BIN)
        }
      }
    }

    for (let edge = 0; edge <= count; edge++) settle(edge)
    for (let edge = count; edge >= 0; edge--) settle(edge)

    let after = 0
    for (let i = 0; i < count; i++) after += bins[i]
    this.drift += Math.abs(after - before) / count
    return slid
  }
}

function newFlake(rng, cfg) {
  const depthEffect = cfg.depth
  const depth = Math.pow(rng.unit(), 1 + 0.7 * depthEffect)
  const bokeh = rng.chance(0.025 * depthEffect)

  let radius = lerp(cfg.sizeMin, cfg.sizeMax, depth)
  let alpha = lerp(lerp(1, 0.45, depthEffect), 1, depth) * rng.range(0.8, 1)
  let fall = lerp(cfg.speedMin, cfg.speedMax, Math.min(depth * 0.75 + rng.range(0, 0.25), 1))

  let kind
  if (bokeh) {
    radius = cfg.sizeMax * rng.range(1.8, 3.2)
    alpha = rng.range(0.14, 0.26)
    fall = cfg.speedMax * rng.range(1.15, 1.5)
    kind = BOKEH
  } else if (cfg.crystals && radius >= 3 && rng.chance(0.65)) {
    kind = CRYSTAL + rng.index(CRYSTAL_SHAPES)
  } else if (depth < 0.35 * depthEffect) {
    kind = SOFT
  } else {
    kind = DOT
  }

  const spin = kind >= CRYSTAL ? rng.range(0.25, 1.1) * (rng.chance(0.5) ? 1 : -1) : 0

  return {
    x: 0,
    y: 0,
    vx: 0,
    vy: fall,
    radius,
    // 0 is far away, 1 is close. Flakes are kept sorted by this so near ones draw on top.
    depth: bokeh ? 2 : depth,
    kind,
    rotation: rng.range(0, TAU),
    landed: false,
    pile: GROUND,
    offset: 0,
    age: 0,
    alpha,
    fade: 1,
    fall,
    sway: cfg.drift * rng.range(0.3, 1),
    swayRate: rng.range(0.7, 1.9) * lerp(1.3, 0.8, depth),
    phase: rng.range(0, TAU),
    inertia: lerp(0.25, 0.7, depth),
    parallax: lerp(1 - 0.4 * depthEffect, 1 + 0.3 * depthEffect, depth),
    spin,
    twinkle: rng.range(1.2, 3.5),
    // Seconds left for a clump knocked off a pile. Regular flakes never expire.
    life: Infinity,
  }
}

// A lump of snow knocked loose from a pile.
function newClump(rng, x, y, vx, vy) {
  return {
    x,
    y,
    vx,
    vy,
    radius: rng.range(1.2, 2.6),
    depth: 1,
    kind: DOT,
    rotation: 0,
    landed: false,
    pile: GROUND,
    offset: 0,
    age: 0,
    alpha: rng.range(0.7, 0.95),
    fade: 1,
    fall: rng.range(170, 260),
    sway: 0,
    swayRate: 1,
    phase: 0,
    inertia: 0.45,
    parallax: 1,
    spin: 0,
    twinkle: 0,
    life: rng.range(2, 3.2),
  }
}

function release(flake) {
  flake.landed = false
  flake.vx = 0
  flake.vy = 0
}

function flakeOpacity(flake, time) {
  let opacity = flake.alpha * clamp(flake.fade, 0, 1)
  if (flake.landed) opacity *= 1 - clamp(flake.age, 0, 1)
  if (flake.life !== Infinity) {
    opacity *= clamp(flake.life / 0.6, 0, 1)
  } else {
    opacity *= 0.88 + 0.12 * Math.sin(time * flake.twinkle + flake.phase)
  }
  return opacity
}

function enterFromTop(flake, rng, width) {
  flake.x = rng.range(-MARGIN, width + MARGIN)
  flake.y = -flake.radius * 2 - rng.range(0, 40)
  flake.vx = 0
  flake.vy = flake.fall
  flake.phase = rng.range(0, TAU)
  flake.landed = false
  flake.fade = 1
}

function advance(flake, dt, time, cfg, cursor) {
  sampleWind(cfg, flake.x, flake.y, time)
  const swing = flake.phase + time * flake.swayRate
  const flutter = flake.sway * (Math.sin(swing) + 0.4 * Math.sin(2.3 * swing + 1.3))

  // A flake swings like a falling leaf: it slows at the ends of each swing.
  const targetVx = windX * flake.parallax + flutter
  const targetVy = flake.fall * (1 - 0.15 * Math.cos(2 * swing)) + windY * flake.parallax
  const follow = 1 - Math.exp(-dt / flake.inertia)
  flake.vx += (targetVx - flake.vx) * follow
  flake.vy += (targetVy - flake.vy) * follow

  if (cursor) {
    const dx = flake.x - cursor.x
    const dy = flake.y - cursor.y
    const distanceSq = dx * dx + dy * dy
    if (distanceSq < cursor.radius * cursor.radius) {
      const distance = Math.max(Math.sqrt(distanceSq), 1)
      const near = Math.pow(1 - distance / cursor.radius, 2)
      flake.vx += (dx / distance) * 700 * near * dt
      flake.vy += (dy / distance) * 700 * near * dt
      // A moving pointer drags the air along with it.
      const speed = Math.sqrt(cursor.vx * cursor.vx + cursor.vy * cursor.vy)
      const drag = Math.min(near * 10 * dt, 1) * Math.min(speed / 200, 1)
      flake.vx += (cursor.vx * 0.6 - flake.vx) * drag
      flake.vy += (cursor.vy * 0.6 - flake.vy) * drag
    }
  }

  flake.x += flake.vx * dt
  flake.y += flake.vy * dt
  flake.rotation += (flake.spin + flake.vx * 0.008) * dt
  flake.fade = Math.min(flake.fade + dt / 1.2, 1)
}

function within(dx, dy) {
  return Math.abs(dx) <= 1.5 && Math.abs(dy) <= 1.5
}

// Everything that happens in the viewport.
class Scene {
  constructor(width, height, cfg, seed) {
    this.width = width
    this.height = height
    this.flakes = []
    // Clumps knocked off piles. They fall, then disappear.
    this.debris = []
    this.piles = []
    this.byKey = new Map()
    // 0 to 1, fades the whole scene in and out.
    this.visibility = 0
    this.shown = true
    this.stamp = 0
    this.rng = new Rng(seed)
    this.populate(cfg)
    this.setLedges(NOTHING, cfg, 0, 0)
  }

  active() {
    return this.shown || this.visibility > 0
  }

  resize(width, height, cfg) {
    if (Math.abs(this.width - width) < 0.5 && Math.abs(this.height - height) < 0.5) return
    this.width = width
    this.height = height
    this.populate(cfg)
  }

  targetCount(cfg) {
    const area = (this.width * this.height) / (1920 * 1080)
    return clamp(Math.round(cfg.intensity * 50 * area), 8, 6000)
  }

  populate(cfg) {
    const target = this.targetCount(cfg)
    if (this.flakes.length > target) {
      // Flakes are sorted by depth, so drop evenly instead of truncating.
      const keepEvery = this.flakes.length / target
      let next = 0
      this.flakes = this.flakes.filter((_, index) => {
        if (index < next) return false
        next += keepEvery
        return true
      })
    }
    while (this.flakes.length < target) {
      const flake = newFlake(this.rng, cfg)
      flake.x = this.rng.range(-MARGIN, this.width + MARGIN)
      flake.y = this.rng.range(-20, this.height)
      flake.fade = -this.rng.range(0, 0.8)
      this.flakes.push(flake)
    }
    this.flakes.sort((a, b) => a.depth - b.depth)
  }

  addPile(key, x, y, width, maxHeight) {
    const pile = new Pile(key, x, y, width, maxHeight, this.rng.range(0, 1000))
    this.piles.push(pile)
    this.byKey.set(key, pile)
    return pile
  }

  releaseFrom(key) {
    for (const flake of this.flakes) {
      if (flake.landed && flake.pile === key) release(flake)
    }
  }

  // Rebuilds the ledges from the elements on the page.
  //
  // `ledges` holds every tracked element that is still in the document, in viewport
  // coordinates. `shiftX` and `shiftY` are how far the page scrolled since the last call:
  // snow rides along with a ledge that only moved because of that, and falls off one that
  // moved on its own.
  setLedges(ledges, cfg, shiftX, shiftY) {
    const stamp = ++this.stamp

    let ground = this.byKey.get(GROUND)
    if (!ground) ground = this.addPile(GROUND, 0, this.height, this.width, cfg.pileHeight * 1.5)
    ground.x = 0
    ground.y = this.height
    if (Math.abs(ground.width - this.width) > 0.5) ground.resize(this.width)
    ground.maxHeight = cfg.pileHeight * 1.5
    ground.setExposed(0, this.width)
    ground.alive = stamp

    for (const ledge of ledges) {
      let pile = this.byKey.get(ledge.id)
      // Rounded corners curve away from the edge line, so snow only sits on the flat part.
      const x = ledge.x + ledge.inset
      const y = ledge.y
      const width = ledge.width - ledge.inset * 2
      if (!ledge.laidOut || width < BIN * 3) {
        if (pile) {
          pile.present = false
          pile.offscreen = false
          pile.alive = stamp
        }
        continue
      }

      const start = Math.max(x, 0)
      const end = Math.min(x + width, this.width)
      // Too close to the top edge and there is no room for snow to be seen.
      const visible = y >= 6 && y <= this.height - 2 && end - start >= BIN * 3

      if (!pile) {
        pile = this.addPile(ledge.id, x, y, width, cfg.pileHeight)
      } else {
        const dx = x - pile.x
        const dy = y - pile.y
        if (!within(dx - shiftX, dy - shiftY) && !within(dx, dy)) {
          // The ledge moved out from under the snow.
          if (pile.present) this.avalanche(pile, dx - shiftX, dy - shiftY)
          pile.clear()
          // Flakes that had just settled on it fall too, instead of riding along.
          this.releaseFrom(pile.key)
        }
        pile.x = x
        pile.y = y
        if (Math.abs(pile.width - width) > 0.5) pile.resize(width)
        pile.maxHeight = cfg.pileHeight
      }

      if (visible) {
        pile.setExposed(start, end)
        if (!pile.present) {
          pile.present = true
          // Snow that scrolls into view is simply there. Snow on an element that was
          // hidden fades in.
          if (!pile.offscreen) pile.reveal = 0
        }
        pile.offscreen = false
      } else {
        // Scrolled out of view. The snow is still there when it comes back.
        pile.present = false
        pile.offscreen = true
      }
      pile.alive = stamp
    }

    for (let index = this.piles.length - 1; index >= 0; index--) {
      const pile = this.piles[index]
      if (pile.alive === stamp) continue
      // The element is gone, so its snow has nothing to sit on.
      if (pile.present) this.avalanche(pile, 0, 0)
      this.removePile(index)
    }
  }

  removePile(index) {
    const pile = this.piles[index]
    this.byKey.delete(pile.key)
    this.piles[index] = this.piles[this.piles.length - 1]
    this.piles.pop()
  }

  // Turns a pile into falling clumps, thrown in the direction the ledge moved.
  avalanche(pile, dx, dy) {
    const rng = this.rng
    const throwX = clamp(dx * 3, -160, 160)
    const throwY = clamp(dy * 2, -120, 60)
    const bins = pile.bins
    let carried = 0
    for (let i = 0; i < bins.length; i++) {
      carried += bins[i] * BIN
      const top = pile.y - bins[i]
      bins[i] = 0
      while (carried >= CLUMP_AREA && this.debris.length < DEBRIS_MAX) {
        carried -= CLUMP_AREA
        const x = pile.x + (i + rng.unit()) * BIN
        const y = rng.range(top, pile.y)
        const vx = throwX + rng.range(-35, 35)
        const vy = throwY + rng.range(-40, 30)
        this.debris.push(newClump(rng, x, y, vx, vy))
      }
    }
    pile.dirty = true
  }

  // Where a falling flake came to rest, if it did.
  tryLand(flake, footBefore, foot, stickiness) {
    for (const pile of this.piles) {
      if (!pile.present || flake.x < pile.x || flake.x >= pile.x + pile.width) continue
      const surface = pile.y - pile.heightAt(flake.x)
      if (footBefore >= surface || foot < surface || !pile.isOpenAt(flake.x)) continue
      const chance = pile.key === GROUND ? GROUND_CHANCE : LEDGE_CHANCE
      if (this.rng.chance(chance * stickiness)) {
        pile.deposit(flake.x, Math.PI * flake.radius * flake.radius * 0.6)
        return pile
      }
    }
    return null
  }

  // Advances the scene by `dt` seconds. `cursor` is in viewport coordinates.
  step(dt, time, cfg, cursor) {
    const target = this.shown ? 1 : 0
    const fade = dt / 0.6
    this.visibility += clamp(target - this.visibility, -fade, fade)
    if (!this.active()) return

    if (
      cursor &&
      !(
        cursor.x > -cursor.radius &&
        cursor.x < this.width + cursor.radius &&
        cursor.y > -cursor.radius &&
        cursor.y < this.height + cursor.radius
      )
    ) {
      cursor = null
    }

    const rng = this.rng
    const width = this.width
    const height = this.height
    const span = width + MARGIN * 2
    const settleTime = cfg.pileHeight > 0 ? SETTLE_TIME : BARE_MELT_TIME

    for (const flake of this.flakes) {
      if (!flake.landed) {
        const footBefore = flake.y + flake.radius * 0.5
        advance(flake, dt, time, cfg, cursor)

        if (flake.x < -MARGIN) {
          flake.x += span
        } else if (flake.x > width + MARGIN) {
          flake.x -= span
        }

        const foot = flake.y + flake.radius * 0.5
        if (flake.vy > 0 && flake.kind !== BOKEH) {
          const pile = this.tryLand(flake, footBefore, foot, 1)
          if (pile) {
            flake.landed = true
            flake.pile = pile.key
            flake.offset = flake.x - pile.x
            flake.age = 0
            continue
          }
        }

        if (flake.y - flake.radius * 3 > height || flake.y < -300) {
          enterFromTop(flake, rng, width)
        }
      } else {
        const pile = this.byKey.get(flake.pile)
        if (!pile || !pile.present || !pile.isOpenAt(pile.x + flake.offset)) {
          // The ledge left. Start falling again from here.
          release(flake)
          continue
        }
        flake.x = pile.x + flake.offset
        flake.y = pile.y - pile.heightAt(flake.x) - flake.radius * 0.35
        flake.age += dt / settleTime
        if (flake.age >= 1) enterFromTop(flake, rng, width)
      }
    }

    let kept = 0
    for (const clump of this.debris) {
      const footBefore = clump.y + clump.radius * 0.5
      advance(clump, dt, time, cfg, cursor)
      clump.life -= dt
      const foot = clump.y + clump.radius * 0.5
      const landed = clump.vy > 0 && this.tryLand(clump, footBefore, foot, 4) !== null
      if (!landed && clump.life > 0 && clump.y < height + 10) this.debris[kept++] = clump
    }
    this.debris.length = kept

    const growth = (GROWTH * cfg.intensity) / 3
    const loose = []
    for (const pile of this.piles) {
      pile.reveal = Math.min(pile.reveal + dt / 0.5, 1)
      const grows = (pile.present || pile.offscreen) && pile.maxHeight > 0
      const slid = pile.update(dt, time, grows ? growth : 0, cfg.meltTime)
      if (pile.present) {
        for (const x of slid) {
          loose.push(x, pile.y - rng.range(0, REPOSE * BIN), rng.range(-12, 12), 10)
        }
      }

      // Sweeping the pointer through a pile knocks the snow off.
      if (!cursor || !pile.present) continue
      const speed = Math.sqrt(cursor.vx * cursor.vx + cursor.vy * cursor.vy)
      const reach = 14
      const surface = pile.y - pile.heightAt(cursor.x)
      if (
        speed < 80 ||
        cursor.x < pile.x - reach ||
        cursor.x > pile.x + pile.width + reach ||
        cursor.y < surface - 10 ||
        cursor.y > pile.y + 8
      ) {
        continue
      }
      const bins = pile.bins
      let knocked = 0
      for (let i = 0; i < bins.length; i++) {
        const center = pile.x + (i + 0.5) * BIN
        const near = 1 - Math.abs(center - cursor.x) / reach
        if (near <= 0 || bins[i] <= 0) continue
        const taken = bins[i] * Math.min(dt * 40 * near, 1)
        bins[i] -= taken
        knocked += taken * BIN
      }
      pile.shed += knocked
      while (pile.shed >= CLUMP_AREA) {
        pile.shed -= CLUMP_AREA
        loose.push(
          cursor.x + rng.range(-reach, reach),
          surface - rng.range(0, 4),
          cursor.vx * 0.3 + rng.range(-50, 50),
          cursor.vy * 0.15 - rng.range(30, 110),
        )
      }
      if (knocked > 0.5) pile.dirty = true
    }

    for (let i = 0; i < loose.length && this.debris.length < DEBRIS_MAX; i += 4) {
      this.debris.push(newClump(rng, loose[i], loose[i + 1], loose[i + 2], loose[i + 3]))
    }

    for (let index = this.piles.length - 1; index >= 0; index--) {
      const pile = this.piles[index]
      if (!pile.present && !pile.offscreen && pile.key !== GROUND && pile.isEmpty()) {
        this.removePile(index)
      }
    }
  }
}

// Sprites are drawn procedurally. Each shape is rendered at a few resolutions so a sprite is
// never scaled down by more than about half, which keeps small flakes from shimmering.
const LEVELS = [12, 24, 48, 96]
const GLINT_SIZE = 24
// A sprite is drawn this many flake radii wide, to leave room for its soft edge.
const EXTENT = [2, 1 / 0.7, 1 / 0.65, 1.55, 1.55, 1.55]
const CRYSTAL_ARMS = [
  // Arm length, [branch position along the arm, branch length] pairs, centre plate size.
  [0.88, [0.45, 0.25, 0.7, 0.17], 0],
  [0.86, [0.55, 0.27], 0],
  [0.84, [0.62, 0.22], 0.3],
]

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = px - ax
  const dy = py - ay
  const ex = bx - ax
  const ey = by - ay
  const t = clamp((dx * ex + dy * ey) / (ex * ex + ey * ey), 0, 1)
  return Math.hypot(dx - ex * t, dy - ey * t)
}

// Opacity of a six-armed crystal at (x, y), with the sprite spanning -1 to 1.
function crystalAlpha(shape, x, y, size) {
  const radius = Math.hypot(x, y)
  // Fold the plane into one half of one arm. The arm lies along +x.
  const sector = Math.PI / 3
  const turned = Math.atan2(y, x) + sector / 2
  const angle = turned - Math.floor(turned / sector) * sector - sector / 2
  const px = radius * Math.cos(angle)
  const py = Math.abs(radius * Math.sin(angle))

  const [arm, branches, plate] = CRYSTAL_ARMS[shape]
  let distance = segmentDistance(px, py, 0, 0, arm, 0)
  for (let i = 0; i < branches.length; i += 2) {
    const start = arm * branches[i]
    const length = branches[i + 1]
    distance = Math.min(
      distance,
      segmentDistance(px, py, start, 0, start + length * 0.5, length * 0.866),
    )
  }

  const pixel = 2 / size
  const halfWidth = Math.max(0.04, pixel * 0.5)
  let alpha = 1 - smoothstep(halfWidth, halfWidth + pixel, distance)
  alpha = Math.max(alpha, 0.18 * Math.exp(-Math.pow(distance / 0.12, 2)))

  if (plate > 0) {
    // A hexagonal plate at the centre, corners on the arms.
    const edge = px * 0.866 + py * 0.5 - plate * 0.866
    alpha = Math.max(alpha, 0.55 * (1 - smoothstep(-pixel, pixel, edge)))
  }

  return alpha * (1 - smoothstep(0.9, 1, radius))
}

function glintRay(along, across) {
  return Math.pow(Math.max(1 - Math.abs(along), 0), 3) * Math.exp(-Math.pow(across * 16, 2))
}

function shapeAlpha(shape, x, y, size) {
  const radius = Math.hypot(x, y)
  switch (shape) {
    case DOT:
      return 1 - smoothstep(0.45, 0.98, radius)
    case SOFT:
      return Math.exp(-Math.pow(radius / 0.45, 2) * 1.4) * (1 - smoothstep(0.85, 1, radius))
    case BOKEH:
      // Out of focus: a wide, even blur with no hard rim.
      return 0.9 * (1 - smoothstep(0.3, 1, radius))
    case GLINT:
      return Math.min(
        Math.exp(-Math.pow(radius / 0.16, 2)) + glintRay(x, y) + glintRay(y, x),
        1,
      )
    default:
      return crystalAlpha(shape - CRYSTAL, x, y, size)
  }
}

function rasterizeShape(shape, size) {
  const SAMPLES = 3
  const mask = new Uint8ClampedArray(size * size)
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let alpha = 0
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const u = (px + (sx + 0.5) / SAMPLES) / size
          const v = (py + (sy + 0.5) / SAMPLES) / size
          alpha += shapeAlpha(shape, u * 2 - 1, v * 2 - 1, size)
        }
      }
      mask[py * size + px] = Math.round(clamp(alpha / (SAMPLES * SAMPLES), 0, 1) * 255)
    }
  }
  return mask
}

function tintMask(mask, size, color) {
  const canvas = document.createElement("canvas")
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext("2d")
  const image = context.createImageData(size, size)
  const data = image.data
  for (let i = 0; i < mask.length; i++) {
    data[i * 4] = color[0]
    data[i * 4 + 1] = color[1]
    data[i * 4 + 2] = color[2]
    data[i * 4 + 3] = mask[i]
  }
  context.putImageData(image, 0, 0)
  return canvas
}

class Sprites {
  constructor() {
    // The shapes never change, only their colour does.
    this.masks = []
    for (let shape = 0; shape < GLINT; shape++) {
      this.masks.push(LEVELS.map(size => rasterizeShape(shape, size)))
    }
    this.glintMask = rasterizeShape(GLINT, GLINT_SIZE)
    this.levels = []
    this.glint = null
  }

  setColor(color) {
    this.levels = this.masks.map(masks =>
      masks.map((mask, level) => tintMask(mask, LEVELS[level], color)),
    )
    this.glint = tintMask(this.glintMask, GLINT_SIZE, color)
  }

  // The sprite for a flake drawn `half` logical pixels to each side.
  flake(kind, half, scale) {
    const pixels = half * 2 * scale
    let level = LEVELS.length - 1
    for (let i = 0; i < LEVELS.length; i++) {
      if (LEVELS[i] >= pixels) {
        level = i
        break
      }
    }
    return this.levels[kind][level]
  }
}

// Draws a pile into its own canvas: white on top, shading to a cool shadow with depth, with
// a soft top edge that lets thin snow look thin.
function rasterizePile(pile, scale, color) {
  const pad = pile.maxHeight + 3
  const width = Math.max(Math.ceil(pile.width * scale), 1)
  const height = Math.max(Math.ceil((pad + 1) * scale), 1)
  if (!pile.canvas || pile.canvas.width !== width || pile.canvas.height !== height) {
    pile.canvas = document.createElement("canvas")
    pile.canvas.width = width
    pile.canvas.height = height
    pile.context = pile.canvas.getContext("2d")
    pile.image = pile.context.createImageData(width, height)
  } else {
    pile.image.data.fill(0)
  }

  const data = pile.image.data
  const bins = pile.bins
  const open = pile.open
  const count = bins.length
  const walled = pile.walled()
  const shaded = [color[0] * 0.78, color[1] * 0.86, color[2] * 0.97]
  const base = pad + 0.5

  // Snow surface, sampled at the middle of every column and smoothed a little. Past the ends
  // there is nothing, or more of the same where a wall holds the snow in.
  const at = i => (open[i] ? bins[i] : 0)
  const surfaceAt = i => {
    const before = i > 0 ? at(i - 1) : walled ? bins[i] : 0
    const after = i + 1 < count ? at(i + 1) : walled ? bins[i] : 0
    return 0.25 * before + 0.5 * at(i) + 0.25 * after
  }

  const span = (ax, ah, bx, bh) => {
    if ((ah < 0.05 && bh < 0.05) || bx <= ax) return
    // Shading follows the distance from the surface along its normal.
    const cosine = (bx - ax) / Math.hypot(bx - ax, bh - ah)
    const first = Math.max(Math.ceil(ax * scale - 0.5), 0)
    const last = Math.min(Math.ceil(bx * scale - 0.5), width)
    for (let cx = first; cx < last; cx++) {
      const x = (cx + 0.5) / scale
      const top = pad - lerp(ah, bh, (x - ax) / (bx - ax))
      const from = Math.max(Math.floor((top - FEATHER) * scale) - 1, 0)
      for (let cy = from; cy < height; cy++) {
        const y = (cy + 0.5) / scale
        const depth = (y - top) * cosine + FEATHER * 0.5
        if (depth <= 0) continue
        const cover = clamp((base - y) * scale + 0.5, 0, 1)
        if (cover <= 0) break
        const shade = clamp((depth - FEATHER) / SHADE_DEPTH, 0, 1)
        const offset = (cy * width + cx) * 4
        data[offset] = lerp(color[0], shaded[0], shade)
        data[offset + 1] = lerp(color[1], shaded[1], shade)
        data[offset + 2] = lerp(color[2], shaded[2], shade)
        data[offset + 3] = Math.min(depth / FEATHER, 1) * cover * 255
      }
    }
  }

  let start = 0
  while (start < count) {
    if (!open[start]) {
      start++
      continue
    }
    let end = start
    while (end < count && open[end]) end++

    // One run of open columns: ledge level at both ends unless a wall is there, the surface
    // in between, sampled every other column. Snow slopes are gentle, so that is smooth enough.
    let ax = start * BIN
    let ah = walled ? surfaceAt(start) : 0
    for (let i = start; i < end; i += 2) {
      let bx
      let bh
      if (i + 1 < end) {
        bx = (i + 1) * BIN
        bh = (surfaceAt(i) + surfaceAt(i + 1)) / 2
      } else {
        bx = (i + 0.5) * BIN
        bh = surfaceAt(i)
      }
      span(ax, ah, bx, bh)
      ax = bx
      ah = bh
    }
    span(ax, ah, Math.min(end * BIN, pile.width), walled ? surfaceAt(end - 1) : 0)
    start = end
  }

  pile.context.putImageData(pile.image, 0, 0)
}

function isLight(element) {
  const match = /rgba?\(([^)]+)\)/.exec(getComputedStyle(element).backgroundColor)
  if (!match) return false
  const [r, g, b, a] = match[1].split(/[\s,/]+/).map(parseFloat)
  if (a === 0) return false
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55
}

// Sets up the overlay. Nothing is drawn until `start()` is called.
export function createSnow(options) {
  const cfg = sanitize(Object.assign({}, DEFAULTS, options))
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")
  if (!context) return null

  canvas.setAttribute("aria-hidden", "true")
  Object.assign(canvas.style, {
    position: "fixed",
    left: "0",
    top: "0",
    pointerEvents: "none",
    zIndex: String(cfg.zIndex),
    display: "none",
  })

  let scene = null
  let sprites = null
  let color = parseColor(cfg.color)
  let scale = 1
  let viewWidth = 0
  let viewHeight = 0
  let time = 0
  let lastFrame = 0
  let request = 0
  let running = false
  let scrollX = 0
  let scrollY = 0
  let ledgesStale = true
  let themeStale = true
  let tracked = []
  let nextId = 1
  const ids = new WeakMap()
  const ledges = []
  const pointer = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    nextX: 0,
    nextY: 0,
    moved: false,
    inside: false,
    seen: -Infinity,
  }

  const themeElement = cfg.theme ? document.querySelector(cfg.theme) : null

  function applyTheme() {
    themeStale = false
    const next = parseColor(themeElement && isLight(themeElement) ? cfg.colorOnLight : cfg.color)
    if (sprites.glint && next.every((channel, i) => channel === color[i])) return
    color = next
    sprites.setColor(color)
    for (const pile of scene.piles) pile.dirty = true
  }

  function findLedges() {
    ledgesStale = false
    tracked = []
    if (!cfg.ledges) return
    for (const element of document.querySelectorAll(cfg.ledges)) {
      let id = ids.get(element)
      if (!id) {
        id = nextId++
        ids.set(element, id)
      }
      const rounding = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0
      tracked.push({element, id, inset: rounding * 0.6})
    }
  }

  function measure() {
    const width = document.documentElement.clientWidth
    const height = window.innerHeight
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    if (width !== viewWidth || height !== viewHeight || ratio !== scale) {
      viewWidth = width
      viewHeight = height
      scale = ratio
      canvas.width = Math.max(Math.round(width * scale), 1)
      canvas.height = Math.max(Math.round(height * scale), 1)
      canvas.style.width = width + "px"
      canvas.style.height = height + "px"
      if (scene) {
        scene.resize(width, height, cfg)
        for (const pile of scene.piles) pile.dirty = true
      }
    }
    if (!scene) {
      scene = new Scene(width, height, cfg, (Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0)
      scrollX = window.scrollX
      scrollY = window.scrollY
    }

    if (ledgesStale) findLedges()
    ledges.length = 0
    for (const entry of tracked) {
      if (!entry.element.isConnected) continue
      const rect = entry.element.getBoundingClientRect()
      ledges.push({
        id: entry.id,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        inset: entry.inset,
        laidOut: rect.width > 0 && rect.height > 0,
      })
    }
    const shiftX = scrollX - window.scrollX
    const shiftY = scrollY - window.scrollY
    scrollX = window.scrollX
    scrollY = window.scrollY
    scene.setLedges(ledges, cfg, shiftX, shiftY)
  }

  // Turns pointer events, which do not line up with frames, into a position and a velocity.
  function readPointer(now) {
    if (!cfg.cursor || !pointer.inside) return null
    if (pointer.moved) {
      const gap = (now - pointer.seen) / 1000
      if (gap <= 0.5) {
        const elapsed = Math.max(gap, 0.005)
        pointer.vx = pointer.vx * 0.4 + ((pointer.nextX - pointer.x) / elapsed) * 0.6
        pointer.vy = pointer.vy * 0.4 + ((pointer.nextY - pointer.y) / elapsed) * 0.6
      } else {
        // The first sample, or the first after a pause. Wherever the pointer went in the
        // meantime, it did not get there in one sweep.
        pointer.vx = 0
        pointer.vy = 0
      }
      pointer.x = pointer.nextX
      pointer.y = pointer.nextY
      pointer.seen = now
      pointer.moved = false
    } else if (now - pointer.seen > 80) {
      pointer.vx *= 0.6
      pointer.vy *= 0.6
    }
    return {
      x: pointer.x,
      y: pointer.y,
      vx: pointer.vx,
      vy: pointer.vy,
      radius: cfg.cursorRadius,
    }
  }

  function drawSprite(flake, x, y, radius, alpha) {
    if (alpha <= 0.003) return
    const half = radius * EXTENT[flake.kind]
    if (x + half < 0 || x - half > viewWidth || y + half < 0 || y - half > viewHeight) return
    const sprite = sprites.flake(flake.kind, half, scale)
    context.globalAlpha = Math.min(alpha, 1)
    if (flake.kind >= CRYSTAL) {
      const cosine = Math.cos(flake.rotation) * scale
      const sine = Math.sin(flake.rotation) * scale
      context.setTransform(cosine, sine, -sine, cosine, x * scale, y * scale)
      context.drawImage(sprite, -half, -half, half * 2, half * 2)
      context.setTransform(scale, 0, 0, scale, 0, 0)
    } else {
      context.drawImage(sprite, x - half, y - half, half * 2, half * 2)
    }
  }

  // Tiny glints that come and go on the surface of the lying snow.
  function drawSparkles(pile, opacity) {
    const SPACING = 56
    const cells = Math.ceil(pile.width / SPACING)
    for (let cell = 0; cell < cells; cell++) {
      const seed = cell * 7.31 + pile.seed
      // Each cell lights up for a moment every few seconds, at a new spot each time.
      const clock = time * 0.35 + (noise3(seed, 1.5, 0.5) + 1) * 4
      const cycle = Math.floor(clock)
      const glow = Math.max(1 - Math.abs((clock - cycle) * 6 - 1), 0)
      if (glow <= 0) continue
      const offset = (noise3(seed, cycle * 0.37, 9.5) + 1) * 0.5
      const x = pile.x + (cell + offset) * SPACING
      const height = pile.heightAt(x)
      if (height < 2.5 || !pile.isOpenAt(x)) continue
      const size = 5 + 4 * glow
      context.globalAlpha = Math.min(glow * opacity, 1)
      context.drawImage(sprites.glint, x - size / 2, pile.y - height + 1.5 - size / 2, size, size)
    }
  }

  function draw() {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    const opacity = scene.visibility * cfg.maxOpacity
    if (opacity <= 0) return

    for (const pile of scene.piles) {
      if (!pile.present) continue
      if (pile.dirty || (pile.drift > 0.2 && time - pile.drawnAt >= PILE_REDRAW)) {
        pile.dirty = false
        pile.drift = 0
        pile.drawnAt = time
        pile.blank = pile.isEmpty()
        if (!pile.blank) rasterizePile(pile, scale, color)
      }
      if (pile.blank) continue
      context.globalAlpha = opacity * pile.reveal * 0.96
      context.drawImage(
        pile.canvas,
        Math.round(pile.x * scale),
        Math.round((pile.y - pile.maxHeight - 3) * scale),
      )
    }

    context.setTransform(scale, 0, 0, scale, 0, 0)
    for (const flake of scene.flakes) {
      // A flake resting on the snow is half sunk into it.
      const radius = flake.landed ? flake.radius * 0.85 : flake.radius
      drawSprite(flake, flake.x, flake.y, radius, flakeOpacity(flake, time) * opacity)
    }
    for (const clump of scene.debris) {
      drawSprite(clump, clump.x, clump.y, clump.radius, flakeOpacity(clump, time) * opacity)
    }
    for (const pile of scene.piles) {
      if (pile.present) drawSparkles(pile, opacity * pile.reveal)
    }
    context.globalAlpha = 1
  }

  function frame(now) {
    request = requestAnimationFrame(frame)
    const elapsed = (now - lastFrame) / 1000
    // Skips whole display frames, so a 120 Hz screen draws every second one.
    if (cfg.fps > 0 && elapsed < 0.75 / cfg.fps) return
    lastFrame = now
    const dt = clamp(elapsed, 0, MAX_STEP)
    time += dt

    measure()
    if (themeStale) applyTheme()
    scene.step(dt, time, cfg, readPointer(now))
    draw()

    if (!scene.active()) {
      cancelAnimationFrame(request)
      request = 0
      canvas.style.display = "none"
    }
  }

  function onPointerMove(event) {
    pointer.nextX = event.clientX
    pointer.nextY = event.clientY
    pointer.moved = true
    pointer.inside = true
  }

  function onPointerGone(event) {
    if (event.type === "pointerleave" || event.pointerType === "touch") pointer.inside = false
  }

  let wired = false
  function wire() {
    wired = true
    document.body.appendChild(canvas)
    window.addEventListener("pointermove", onPointerMove, {passive: true})
    window.addEventListener("pointerup", onPointerGone, {passive: true})
    window.addEventListener("pointercancel", onPointerGone, {passive: true})
    document.documentElement.addEventListener("pointerleave", onPointerGone, {passive: true})
    window.addEventListener("beforeprint", () => {
      canvas.style.visibility = "hidden"
    })
    window.addEventListener("afterprint", () => {
      canvas.style.visibility = ""
    })
    new MutationObserver(() => {
      ledgesStale = true
    }).observe(document.body, {childList: true, subtree: true})
    if (themeElement) {
      new MutationObserver(() => {
        themeStale = true
      }).observe(themeElement, {attributes: true, attributeFilter: ["class", "style"]})
    }
  }

  return {
    start() {
      if (running) return
      running = true
      if (!wired) wire()
      if (!sprites) sprites = new Sprites()
      if (scene) scene.shown = true
      canvas.style.display = "block"
      if (!request) {
        lastFrame = performance.now()
        measure()
        scene.shown = true
        request = requestAnimationFrame(frame)
      }
    },

    // Fades the snow out, then stops drawing.
    stop() {
      if (!running) return
      running = false
      if (scene) scene.shown = false
    },

    get running() {
      return running
    },
  }
}
