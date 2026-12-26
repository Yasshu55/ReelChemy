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
      "shine": null,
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
      "focus": {
        "as": "usual",
        "scale": 1,
        "uppercase": false
      },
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
      "onSheet": {},
      "heading": "capitals",
      "rows": "cards",
      "share": "squares",
      "figure": "accent",
      "card": "bar",
      "marks": "drawn",
      "chapter": "leaves",
      "clips": "edges"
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
    "window": {
      "edge": "clean"
    },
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
        "giant",
        "chapter",
        "generated"
      ],
      "handwriting": true,
      "scenesPerMinute": null
    }
  },
  {
    "id": "bold-editorial",
    "name": "Bold Editorial",
    "description": "A white page, black capitals and one loud orange. Clips stand in halves and stacks, like a magazine.",
    "colors": {
      "paper": "#FFFFFF",
      "grid": "#F3F3F1",
      "sheet": "#F4F3F0",
      "line": "#D6D4CE",
      "ink": "#0E0E0E",
      "muted": "#5F5D58",
      "accent": "#E8501A",
      "shine": null,
      "bar": "#0E0E0E",
      "marker": "#FFC9A8"
    },
    "background": {
      "pattern": "plain",
      "size": 54
    },
    "captions": {
      "preset": "signature",
      "textColor": "#FFFFFF",
      "highlightColor": "#E8501A",
      "uppercase": true,
      "blockRadius": 0.06,
      "focus": {
        "as": "block",
        "scale": 1.2,
        "uppercase": true
      },
      "vertical": {
        "positionY": 70,
        "fontSize": 66,
        "wordsPerLine": 3
      },
      "horizontal": {
        "positionY": 84,
        "fontSize": 54,
        "wordsPerLine": 4
      }
    },
    "graphics": {
      "panel": null,
      "onSheet": {},
      "heading": "capitals",
      "rows": "lines",
      "share": "squares",
      "figure": "accent",
      "card": "plain",
      "marks": "clean",
      "chapter": "leaves",
      "clips": "cards"
    },
    "giant": {
      "letters": "sans",
      "color": "accent",
      "dim": 0.1,
      "outline": false,
      "frame": false
    },
    "footage": {
      "saturation": 1.05,
      "brightness": 1.02,
      "contrast": 1.05
    },
    "motion": {
      "tilt": 0,
      "rise": 0.8
    },
    "window": {
      "radius": 34,
      "edge": "clean"
    },
    "layouts": {
      "vertical": {
        "split": {
          "speaker": [
            5,
            49.5,
            95,
            89
          ],
          "graphic": [
            6,
            5,
            94,
            37.5
          ],
          "caption": {
            "center": 43.5,
            "height": 210
          }
        },
        "graphic": {
          "graphic": [
            6,
            8,
            94,
            70
          ],
          "caption": {
            "center": 79,
            "height": 260
          }
        },
        "cover": {
          "graphic": [
            4,
            4,
            96,
            74
          ],
          "caption": {
            "center": 82,
            "height": 260
          }
        }
      },
      "horizontal": {
        "split": {
          "speaker": [
            52,
            6,
            97,
            78
          ],
          "graphic": [
            4,
            7,
            49,
            77
          ],
          "caption": {
            "center": 88.5,
            "height": 160
          }
        },
        "graphic": {
          "graphic": [
            8,
            8,
            92,
            77
          ],
          "caption": {
            "center": 88.5,
            "height": 160
          }
        },
        "cover": {
          "graphic": [
            3,
            5,
            97,
            78
          ],
          "caption": {
            "center": 88.5,
            "height": 160
          }
        }
      }
    },
    "uses": {
      "layouts": [
        "speaker",
        "split",
        "graphic",
        "band",
        "cover"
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
        "icons",
        "giant",
        "chapter",
        "generated"
      ],
      "handwriting": false,
      "scenesPerMinute": 16
    }
  },
  {
    "id": "clean-explainer",
    "name": "Clean Explainer",
    "description": "Calm and clear. Graphics lie on your own shot, blurred and dark, and every part has its title.",
    "colors": {
      "paper": "#36312D",
      "grid": "#3C3733",
      "sheet": "#423C37",
      "line": "#6A625C",
      "ink": "#FFFFFF",
      "muted": "#D2CBC4",
      "accent": "#F26B47",
      "shine": null,
      "bar": "#B9B1AA",
      "marker": "#FFD9A8"
    },
    "background": {
      "pattern": "footage",
      "size": 54
    },
    "captions": {
      "preset": "signature",
      "textColor": "#FFFFFF",
      "highlightColor": "#FF7A57",
      "uppercase": false,
      "blockRadius": 0,
      "focus": {
        "as": "text",
        "scale": 1,
        "uppercase": false
      },
      "vertical": {
        "positionY": 74,
        "fontSize": 64,
        "wordsPerLine": 4
      },
      "horizontal": {
        "positionY": 85,
        "fontSize": 52,
        "wordsPerLine": 5
      }
    },
    "graphics": {
      "panel": {
        "radius": 30,
        "padding": 46,
        "layouts": [
          "split",
          "band"
        ]
      },
      "onSheet": {
        "paper": "#F4F2EF",
        "sheet": "#FFFFFF",
        "line": "#DDD8D2",
        "ink": "#1C1917",
        "muted": "#6A635C",
        "accent": "#D9502C",
        "bar": "#57504A"
      },
      "heading": "title",
      "rows": "lines",
      "share": "dots",
      "figure": "accent",
      "card": "plain",
      "marks": "clean",
      "chapter": "stays",
      "clips": "cards"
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
      "rise": 0.5
    },
    "window": {
      "radius": 30,
      "edge": "clean"
    },
    "layouts": {
      "vertical": {
        "graphic": {
          "graphic": [
            7,
            8,
            93,
            70
          ],
          "caption": {
            "center": 80,
            "height": 230
          }
        },
        "cover": {
          "graphic": [
            5,
            7,
            95,
            71
          ],
          "caption": {
            "center": 80,
            "height": 230
          }
        }
      },
      "horizontal": {
        "split": {
          "speaker": [
            60,
            14,
            96,
            74
          ],
          "graphic": [
            4,
            10,
            57,
            78
          ],
          "caption": {
            "center": 88,
            "height": 150
          }
        },
        "corner": {
          "speaker": [
            76,
            22,
            96,
            60
          ],
          "graphic": [
            4,
            8,
            73,
            79
          ],
          "caption": {
            "center": 89,
            "height": 150
          }
        },
        "graphic": {
          "graphic": [
            12,
            8,
            88,
            79
          ],
          "caption": {
            "center": 89,
            "height": 150
          }
        },
        "cover": {
          "graphic": [
            5,
            7,
            95,
            79
          ],
          "caption": {
            "center": 89,
            "height": 150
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
        "cover"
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
        "chat",
        "chapter",
        "generated"
      ],
      "handwriting": false,
      "scenesPerMinute": 8
    }
  },
  {
    "id": "golden-documentary",
    "name": "Golden Documentary",
    "description": "Dark brown and gold. The speaker stands aside and fades into the dark, and the key word shines in capitals.",
    "colors": {
      "paper": "#0E0906",
      "grid": "#4A2A0E",
      "sheet": "#2B1D15",
      "line": "#6B5140",
      "ink": "#FBF4E6",
      "muted": "#CDBBA4",
      "accent": "#C2832A",
      "shine": "#F8DE9A",
      "bar": "#A58E78",
      "marker": "#F1D58B"
    },
    "background": {
      "pattern": "glow",
      "size": 54
    },
    "captions": {
      "preset": "signature",
      "textColor": "#FBF4E6",
      "highlightColor": "#D99A35",
      "uppercase": false,
      "blockRadius": 0,
      "focus": {
        "as": "text",
        "scale": 1.5,
        "uppercase": true
      },
      "vertical": {
        "positionY": 74,
        "fontSize": 62,
        "wordsPerLine": 4
      },
      "horizontal": {
        "positionY": 84,
        "fontSize": 52,
        "wordsPerLine": 5
      }
    },
    "graphics": {
      "panel": null,
      "onSheet": {
        "paper": "#F3EAD6",
        "sheet": "#FFFBEF",
        "line": "#E6D6B4",
        "ink": "#2A1A0C",
        "muted": "#77624A",
        "accent": "#A8691A",
        "shine": null,
        "bar": "#5C4630"
      },
      "heading": "capitals",
      "rows": "lines",
      "share": "dots",
      "figure": "accent",
      "card": "plain",
      "marks": "clean",
      "chapter": "leaves",
      "clips": "edges"
    },
    "giant": {
      "letters": "sans",
      "color": "accent",
      "dim": 0.6,
      "outline": false,
      "frame": false
    },
    "footage": {
      "saturation": 0.88,
      "brightness": 0.96,
      "contrast": 1.08
    },
    "motion": {
      "tilt": 0,
      "rise": 0.6
    },
    "window": {
      "radius": 14,
      "edge": "soft"
    },
    "layouts": {
      "vertical": {
        "split": {
          "speaker": [
            0,
            35,
            100,
            80
          ],
          "graphic": [
            7,
            5,
            93,
            34.5
          ],
          "caption": {
            "center": 86,
            "height": 210
          }
        },
        "corner": {
          "speaker": [
            24,
            60,
            76,
            80
          ],
          "graphic": [
            7,
            6,
            93,
            58
          ],
          "caption": {
            "center": 86,
            "height": 210
          }
        }
      },
      "horizontal": {
        "split": {
          "speaker": [
            0,
            0,
            56,
            80
          ],
          "graphic": [
            57,
            9,
            95.5,
            79
          ],
          "caption": {
            "center": 89.5,
            "height": 160
          }
        },
        "corner": {
          "speaker": [
            0,
            24,
            30,
            80
          ],
          "graphic": [
            31,
            9,
            95.5,
            79
          ],
          "caption": {
            "center": 89.5,
            "height": 160
          }
        },
        "graphic": {
          "graphic": [
            10,
            8,
            90,
            78
          ],
          "caption": {
            "center": 88.5,
            "height": 160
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
        "cover"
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
        "giant",
        "chapter",
        "generated"
      ],
      "handwriting": false,
      "scenesPerMinute": 13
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
      "shine": null,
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
      "focus": {
        "as": "usual",
        "scale": 1,
        "uppercase": false
      },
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
      "onSheet": {},
      "heading": "capitals",
      "rows": "lines",
      "share": "squares",
      "figure": "accent",
      "card": "bar",
      "marks": "clean",
      "chapter": "leaves",
      "clips": "edges"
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
      "radius": 6,
      "edge": "clean"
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
      "shine": null,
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
      "focus": {
        "as": "usual",
        "scale": 1,
        "uppercase": false
      },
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
        "padding": 46,
        "layouts": [
          "split",
          "corner",
          "graphic",
          "band"
        ]
      },
      "onSheet": {},
      "heading": "pill",
      "rows": "lines",
      "share": "dots",
      "figure": "ink",
      "card": "plain",
      "marks": "clean",
      "chapter": "leaves",
      "clips": "edges"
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
      "radius": 40,
      "edge": "clean"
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
