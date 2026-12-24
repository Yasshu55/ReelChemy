/// <reference lib="dom" />
// Draws the clip's speaker: an invented, clearly drawn person in a room. All of
// this runs in the browser that make.ts opens, so it may use nothing from
// outside this file.

function brush(ctx: CanvasRenderingContext2D) {
  const shape = (color: string, draw: () => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    draw();
    ctx.fill();
  };
  const oval = (x: number, y: number, rx: number, ry: number, turn = 0) => {
    ctx.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
    ctx.ellipse(x, y, rx, ry, turn, 0, 7);
  };
  return { shape, oval };
}

/** The room, out of focus. Blurring is slow, so it is drawn only once. */
function drawRoom(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const { shape, oval } = brush(ctx);
  ctx.filter = "blur(5px)";
  const wall = ctx.createLinearGradient(0, 0, 720, 1280);
  wall.addColorStop(0, "#B9A48E");
  wall.addColorStop(1, "#7D6857");
  ctx.fillStyle = wall;
  ctx.fillRect(-20, -20, 760, 1320);
  for (const y of [300, 560]) shape("#5A3F2B", () => ctx.rect(-20, y, 200, 18));
  ["#8C4A3A", "#D8C6A4", "#4F6460", "#C08A4E", "#3E4A5C", "#A7B09A"].forEach((color, i) => {
    shape(color, () => ctx.rect(8 + i * 26, 190 + (i % 3) * 14, 22, 110 - (i % 3) * 14));
    shape(color, () => ctx.rect(140 - i * 26, 456 + (i % 2) * 20, 22, 104 - (i % 2) * 20));
  });
  shape("#3B332D", () => ctx.rect(566, 130, 170, 220));
  shape("#CDBDA6", () => ctx.rect(580, 144, 142, 192));
  shape("#8A9A83", () => oval(650, 250, 46, 60));
  for (let i = 0; i < 9; i += 1) {
    shape(i % 2 ? "#4C6B41" : "#5F8050", () => oval(610 + (i * 37) % 110, 560 + (i * 53) % 150, 40, 18, i));
  }
  const glow = ctx.createRadialGradient(655, 800, 10, 655, 800, 190);
  glow.addColorStop(0, "rgba(255, 214, 140, 0.95)");
  glow.addColorStop(1, "rgba(255, 190, 110, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(420, 580, 320, 440);
}

/**
 * @param ms time in the clip
 * @param mouth how far the mouth is open, 0 to 1
 * @param energy how much the speaker moves, 0 to 1
 */
function drawSpeaker(canvas: HTMLCanvasElement, room: HTMLCanvasElement, ms: number, mouth: number, energy: number) {
  const ctx = canvas.getContext("2d")!;
  const { shape, oval } = brush(ctx);
  const t = ms / 1000;
  const wave = (hz: number, phase = 0) => Math.sin(2 * Math.PI * hz * t + phase);
  const line = (color: string, width: number, points: number[]) => {
    const [x = 0, y = 0, cx = 0, cy = 0, ex = 0, ey = 0] = points;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(cx, cy, ex, ey);
    ctx.stroke();
  };

  ctx.drawImage(room, 0, 0);
  ctx.save();

  // Body. Breathing and talking move it a little.
  ctx.translate(wave(0.13) * 7, wave(0.21) * 5);
  shape("#2F3527", () => {
    ctx.moveTo(-60, 1330);
    ctx.bezierCurveTo(-40, 900, 90, 830, 270, 780);
    ctx.lineTo(450, 780);
    ctx.bezierCurveTo(640, 830, 760, 900, 790, 1330);
  });
  shape("#A66F4C", () => {
    ctx.moveTo(275, 640);
    ctx.lineTo(445, 640);
    ctx.lineTo(462, 790);
    ctx.quadraticCurveTo(360, 890, 258, 790);
  });
  line("#23281C", 9, [255, 790, 360, 900, 465, 790]);
  shape("#17191A", () => ctx.roundRect(344, 905, 30, 44, 10));
  line("#17191A", 4, [359, 949, 362, 1010, 350, 1080]);

  // Head. Nods a little with the voice.
  ctx.save();
  ctx.translate(360, 640);
  ctx.rotate(wave(0.31, 1) * 0.02 + wave(0.9) * 0.012 * energy);
  ctx.translate(-360, -640 + energy * 6);
  const skin = "#C58A62";
  shape(skin, () => { oval(192, 470, 26, 46); oval(528, 470, 26, 46); });
  shape(skin, () => oval(360, 450, 168, 222));
  // Beard, then the face above it.
  shape("#2B1E17", () => {
    ctx.moveTo(196, 470);
    ctx.bezierCurveTo(200, 640, 270, 694, 360, 694);
    ctx.bezierCurveTo(450, 694, 520, 640, 524, 470);
    ctx.bezierCurveTo(500, 560, 440, 548, 360, 540);
    ctx.bezierCurveTo(280, 548, 220, 560, 196, 470);
  });
  shape("#2B1E17", () => {
    for (let i = 0; i < 13; i += 1) {
      const a = Math.PI * (1.04 + (i / 12) * 0.92);
      oval(360 + Math.cos(a) * 166, 400 + Math.sin(a) * 176, 50, 44, i);
    }
    ctx.rect(230, 235, 260, 70);
  });
  const open = 3 + mouth * 32;
  shape("#5A1F1C", () => oval(360, 606, 46 - mouth * 8, open));
  if (mouth > 0.25) shape("#F2EBE1", () => ctx.roundRect(328, 606 - open + 3, 64, 7 + mouth * 3, 4));
  line("#A85C4C", 8, [310, 604 - open * 0.4, 360, 590 - open, 410, 604 - open * 0.4]);
  line("#B5685A", 9, [314, 608 + open * 0.4, 360, 624 + open, 406, 608 + open * 0.4]);
  line("#A9714D", 9, [352, 440, 330, 530, 378, 524]);
  // A blink every three seconds or so.
  const blink = Math.max(0, 1 - Math.abs(((t + 0.8) % 2.9) - 0.1) / 0.09);
  for (const x of [288, 432]) {
    shape("#F7F1E8", () => oval(x, 440, 31, 19 * (1 - blink) + 1));
    if (blink < 0.7) {
      shape("#3A2417", () => oval(x + wave(0.17) * 3, 441, 13, 14 * (1 - blink)));
      shape("#FFFFFF", () => oval(x + 5, 436, 4, 4 * (1 - blink)));
    }
    line("#2B1E17", 15, [x - 40, 398 - energy * 7, x, 378 - energy * 10, x + 40, 396 - energy * 7]);
  }
  ctx.restore();

  // One hand explains.
  const lift = energy * 60;
  ctx.save();
  ctx.translate(150 + wave(0.8) * 10 * energy, 1130 - lift);
  ctx.rotate(-0.25 + wave(1.1) * 0.08 * energy);
  shape("#C58A62", () => {
    ctx.roundRect(-52, 0, 104, 260, 40);
    [-44, -15, 14, 42].forEach((x, i) => ctx.roundRect(x - 13, -96 + Math.abs(i - 1.4) * 16, 25, 150, 13));
    oval(66, 44, 18, 56, -0.6);
  });
  for (const x of [-30, -1, 28]) line("#A8714C", 3, [x, -20, x, 10, x, 34]);
  ctx.restore();
  ctx.restore();
}

/** Everything above, for a page that has no modules. */
export const speakerScript = [brush, drawRoom, drawSpeaker].map(String).join("\n");
export type DrawRoom = typeof drawRoom;
export type DrawSpeaker = typeof drawSpeaker;
