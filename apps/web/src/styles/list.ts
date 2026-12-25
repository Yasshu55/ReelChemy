// Made from the folders in styles/ by `pnpm styles:check`. Do not edit.
import type { Style } from "@reelchemy/edl";

export const STYLES: readonly Style[] = [
  {
    "id": "paper",
    "name": "Paper",
    "description": "Warm grid paper with hand-drawn rings and arrows. The speaker fills the picture.",
    "colors": {
      "paper": "#FAF7F1",
      "grid": "#F2EDE3",
      "sheet": "#FFFFFF",
      "line": "#E4DDD0",
      "ink": "#1A1714",
      "muted": "#6F6557",
      "accent": "#D9480F",
      "bar": "#1A1714",
      "marker": "#FFE66B"
    },
    "background": {
      "pattern": "grid",
      "size": 54
    },
    "captions": {
      "preset": "signature",
      "textColor": "#FFFFFF",
      "highlightColor": "#F5A742",
      "uppercase": false,
      "blockRadius": 0,
      "vertical": {
        "positionY": 72,
        "fontSize": 84,
        "wordsPerLine": 4
      },
      "horizontal": {
        "positionY": 85,
        "fontSize": 60,
        "wordsPerLine": 5
      }
    },
    "graphics": {
      "panel": null,
      "heading": "capitals",
      "rows": "cards",
      "share": "squares",
      "figure": "accent",
      "card": "bar",
      "marks": "drawn"
    },
    "giant": {
      "letters": "sans",
      "color": "text",
      "dim": 0.35,
      "outline": false,
      "frame": false
    },
    "footage": {
      "saturation": 1,
      "brightness": 1,
      "contrast": 1
    },
    "motion": {
      "tilt": 1,
      "rise": 1
    },
    "window": {},
    "layouts": {
      "vertical": {},
      "horizontal": {}
    },
    "uses": {
      "layouts": [
        "speaker",
        "split",
        "corner",
        "graphic",
        "band",
        "cover"
      ],
      "graphics": [
        "asset",
        "paper_stack",
        "comparison",
        "takeaway",
        "evidence",
        "figure",
        "list",
        "card",
        "clip",
        "phrase",
        "contrast",
        "steps",
        "curve",
        "icons",
        "chat",
        "giant"
      ],
      "handwriting": true,
      "scenesPerMinute": null
    }
  },
  {
    "id": "kinetic-noir",
    "name": "Kinetic Noir",
    "description": "Black, bone white and one red. The room goes dark, and huge words stand behind the speaker.",
    "colors": {
      "paper": "#0B0B0C",
      "grid": "#151517",
      "sheet": "#19191C",
      "line": "#34343A",
      "ink": "#F5F2EA",
      "muted": "#A5A19A",
      "accent": "#F0382B",
      "bar": "#8B8780",
      "marker": "#F0382B"
    },
    "background": {
      "pattern": "plain",
      "size": 54
    },
    "captions": {
      "preset": "signature",
      "textColor": "#F5F2EA",
      "highlightColor": "#FF5A4A",
      "uppercase": false,
      "blockRadius": 0,
      "vertical": {
        "positionY": 72,
        "fontSize": 80,
        "wordsPerLine": 3
      },
      "horizontal": {
        "positionY": 85,
        "fontSize": 60,
        "wordsPerLine": 4
      }
    },
    "graphics": {
      "panel": null,
      "heading": "capitals",
      "rows": "lines",
      "share": "squares",
      "figure": "accent",
      "card": "bar",
      "marks": "clean"
    },
    "giant": {
      "letters": "narrow",
      "color": "accent",
      "dim": 1,
      "outline": true,
      "frame": true
    },
    "footage": {
      "saturation": 0.72,
      "brightness": 0.97,
      "contrast": 1.1
    },
    "motion": {
      "tilt": 0,
      "rise": 0.5
    },
    "window": {
      "radius": 6
    },
    "layouts": {
      "vertical": {},
      "horizontal": {}
    },
    "uses": {
      "layouts": [
        "speaker",
        "split",
        "graphic",
        "cover"
      ],
      "graphics": [
        "asset",
        "comparison",
        "takeaway",
        "evidence",
        "figure",
        "card",
        "clip",
        "phrase",
        "contrast",
        "curve",
        "giant"
      ],
      "handwriting": true,
      "scenesPerMinute": 14
    }
  },
  {
    "id": "studio-cards",
    "name": "Studio Cards",
    "description": "One clean white card for each idea, on a calm sage background. The speaker stays in a window.",
    "colors": {
      "paper": "#EAEBE1",
      "grid": "#E3E4D9",
      "sheet": "#FFFFFF",
      "line": "#E2DED3",
      "ink": "#1A1B18",
      "muted": "#6B6A60",
      "accent": "#CB6238",
      "bar": "#5E6B5C",
      "marker": "#F2E07A"
    },
    "background": {
      "pattern": "grid",
      "size": 90
    },
    "captions": {
      "preset": "signature",
      "textColor": "#FFFFFF",
      "highlightColor": "#CB6238",
      "uppercase": false,
      "blockRadius": 0.16,
      "vertical": {
        "fontSize": 74
      },
      "horizontal": {
        "fontSize": 60
      }
    },
    "graphics": {
      "panel": {
        "radius": 26,
        "padding": 46
      },
      "heading": "pill",
      "rows": "lines",
      "share": "dots",
      "figure": "ink",
      "card": "plain",
      "marks": "clean"
    },
    "giant": {
      "letters": "sans",
      "color": "text",
      "dim": 0.35,
      "outline": false,
      "frame": false
    },
    "footage": {
      "saturation": 1,
      "brightness": 1,
      "contrast": 1
    },
    "motion": {
      "tilt": 0,
      "rise": 0.6
    },
    "window": {
      "radius": 40
    },
    "layouts": {
      "vertical": {
        "speaker": {
          "speaker": [
            11,
            27,
            89,
            67
          ],
          "graphic": [
            8,
            6,
            92,
            11
          ],
          "caption": {
            "center": 19,
            "height": 200
          },
          "card": [
            15,
            61.5,
            85,
            71
          ]
        },
        "split": {
          "speaker": [
            19,
            56.5,
            81,
            88
          ],
          "graphic": [
            6,
            5.5,
            94,
            42.5
          ],
          "caption": {
            "center": 49.5,
            "height": 200
          }
        },
        "corner": {
          "speaker": [
            31,
            69.5,
            69,
            91
          ],
          "graphic": [
            6,
            5.5,
            94,
            57
          ],
          "caption": {
            "center": 63.2,
            "height": 180
          }
        },
        "graphic": {
          "graphic": [
            6,
            7,
            94,
            70
          ],
          "caption": {
            "center": 78,
            "height": 220
          }
        },
        "band": {
          "speaker": [
            19,
            56.5,
            81,
            88
          ],
          "graphic": [
            6,
            5.5,
            94,
            42.5
          ],
          "caption": {
            "center": 49.5,
            "height": 200
          }
        }
      },
      "horizontal": {
        "speaker": {
          "speaker": [
            17,
            5.5,
            83,
            76
          ],
          "graphic": [
            4,
            6,
            16.5,
            14
          ],
          "caption": {
            "center": 88,
            "height": 170
          },
          "card": [
            32,
            66,
            68,
            80
          ]
        },
        "split": {
          "speaker": [
            60,
            14,
            95.5,
            72
          ],
          "graphic": [
            4.5,
            7,
            57,
            78
          ],
          "caption": {
            "center": 88,
            "height": 170
          }
        },
        "corner": {
          "speaker": [
            74,
            24,
            95.5,
            62
          ],
          "graphic": [
            4.5,
            7,
            71.5,
            78
          ],
          "caption": {
            "center": 88,
            "height": 170
          }
        },
        "graphic": {
          "graphic": [
            12,
            6,
            88,
            78
          ],
          "caption": {
            "center": 88,
            "height": 170
          }
        },
        "band": {
          "speaker": [
            60,
            14,
            95.5,
            72
          ],
          "graphic": [
            4.5,
            7,
            57,
            78
          ],
          "caption": {
            "center": 88,
            "height": 170
          }
        }
      }
    },
    "uses": {
      "layouts": [
        "speaker",
        "split",
        "corner",
        "graphic",
        "band"
      ],
      "graphics": [
        "asset",
        "comparison",
        "takeaway",
        "evidence",
        "figure",
        "list",
        "card",
        "clip",
        "phrase",
        "contrast",
        "steps",
        "curve",
        "icons",
        "chat"
      ],
      "handwriting": false,
      "scenesPerMinute": 14
    }
  }
];
