import type { ViewerAsset } from "@yggdrasil/plugin-api";
import { describe, expect, it } from "vitest";
import { pixelsFromRgba } from "../src/decode.ts";
import {
  ASSUMED_FRAME_RATE,
  dicomCine,
  edgeLabels,
  exifPresentation,
  isClip,
  orientationLabel,
  scaleBar,
  sliceThickness,
  stackImages,
  windowPresets,
  zoomPercent,
} from "../src/stack.ts";

const instance = (id: string, dicom: NonNullable<ViewerAsset["meta"]["dicom"]>): ViewerAsset => ({
  id,
  meta: { kind: "asset", format: "dicom", mediaType: "application/dicom", dicom },
});

describe("stackImages", () => {
  it("sorts instances along the slice normal, whatever their upload order", () => {
    const axial = [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number];
    const assets = [5, -5, 0, 10].map((z, n) =>
      instance(`a${n}`, { imagePositionPatient: [0, 0, z], imageOrientationPatient: axial }),
    );
    expect(stackImages(assets).map(({ assetId }) => assetId)).toEqual(["a1", "a2", "a0", "a3"]);
  });

  it("follows an oblique normal, not z", () => {
    // Sagittal slices: rows along y, columns along −z, so the normal is −x.
    const sagittal = [0, 1, 0, 0, 0, -1] as [number, number, number, number, number, number];
    const assets = [3, 1, 2].map((x, n) =>
      instance(`s${n}`, { imagePositionPatient: [x, 9, 9 - x], imageOrientationPatient: sagittal }),
    );
    expect(stackImages(assets).map(({ assetId }) => assetId)).toEqual(["s0", "s2", "s1"]);
  });

  it("falls back to the instance number, then the upload order", () => {
    const assets = [
      instance("n3", { instanceNumber: 3 }),
      instance("none", {}),
      instance("n1", { instanceNumber: 1 }),
    ];
    expect(stackImages(assets).map(({ assetId }) => assetId)).toEqual(["n1", "n3", "none"]);
  });

  it("gives a multi-frame instance one image per frame, and pictures one each", () => {
    const photo: ViewerAsset = {
      id: "p",
      meta: { kind: "asset", format: "png", mediaType: "image/png" },
    };
    expect(stackImages([instance("mf", { frames: 3 }), photo])).toEqual([
      { assetId: "mf", frame: 1 },
      { assetId: "mf", frame: 2 },
      { assetId: "mf", frame: 3 },
      { assetId: "p" },
    ]);
  });
});

describe("stackImages of an enhanced multi-frame instance", () => {
  it("lists its frames by position along the normal, not in file order", () => {
    const axial = [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number];
    const mf = instance("mf", {
      frames: 4,
      imageOrientationPatient: axial,
      framePositions: [
        [0, 0, 6],
        [0, 0, 0],
        [0, 0, 9],
        [0, 0, 3],
      ],
    });
    expect(stackImages([mf]).map(({ frame }) => frame)).toEqual([2, 4, 1, 3]);
    // Without a position per frame (a cine loop), file order.
    const cine = instance("cine", { frames: 3, imageOrientationPatient: axial });
    expect(stackImages([cine]).map(({ frame }) => frame)).toEqual([1, 2, 3]);
  });
});

describe("orientation letters", () => {
  it("names LPS directions, strongest first", () => {
    expect(orientationLabel([-1, 0, 0])).toBe("R");
    expect(orientationLabel([0, 1, 0])).toBe("P");
    expect(orientationLabel([0, 0, 1])).toBe("S");
    expect(orientationLabel([0.3, -0.9, 0.1])).toBe("AL");
  });

  it("labels an axial stack radiologically: R left, A top", () => {
    // Cornerstone's axial camera: up is anterior (−y), the normal points to the feet.
    expect(edgeLabels([0, -1, 0], [0, 0, -1])).toEqual({
      top: "A",
      bottom: "P",
      left: "R",
      right: "L",
    });
  });
});

describe("exifPresentation", () => {
  it("maps every EXIF orientation to a flip then a rotation", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(exifPresentation)).toEqual([
      { rotation: 0, flipHorizontal: false },
      { rotation: 0, flipHorizontal: true },
      { rotation: 180, flipHorizontal: false },
      { rotation: 180, flipHorizontal: true },
      { rotation: 270, flipHorizontal: true },
      { rotation: 90, flipHorizontal: false },
      { rotation: 90, flipHorizontal: true },
      { rotation: 270, flipHorizontal: false },
    ]);
    expect(exifPresentation(undefined)).toEqual(exifPresentation(1));
  });
});

describe("zoomPercent", () => {
  it("is 100 at one image pixel per screen pixel", () => {
    expect(zoomPercent(0.78, 0.78)).toBe(100);
    expect(zoomPercent(0.7, 0.5)).toBe(140);
    expect(zoomPercent(1, 0)).toBeUndefined();
  });
});

describe("sliceThickness", () => {
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  it("is the spacing along the normal", () => {
    expect(sliceThickness(identity, [0.78, 0.78, 2.5], [0, 0, 1])).toBe(2.5);
    expect(sliceThickness(identity, [0.78, 0.78, 2.5], [0, -1, 0])).toBe(0.78);
    expect(sliceThickness(identity, [1, 1, 1], [0, 0, 0])).toBeUndefined();
  });
  it("follows an oblique normal", () => {
    const n = [0, Math.SQRT1_2, Math.SQRT1_2];
    expect(sliceThickness(identity, [1, 2, 2], n)).toBe(2);
  });
});

describe("scaleBar", () => {
  it("picks the longest round length that fits", () => {
    expect(scaleBar(0.5, 200)).toEqual({ mm: 100, pixels: 200 });
    expect(scaleBar(0.3, 200)).toEqual({ mm: 50, pixels: 50 / 0.3 });
    expect(scaleBar(4, 100)).toEqual({ mm: 200, pixels: 50 });
  });

  it("gives nothing without millimetres or room", () => {
    expect(scaleBar(0, 100)).toBeUndefined();
    expect(scaleBar(0.0001, 100)).toBeUndefined();
  });
});

describe("windowPresets", () => {
  it("offers CT presets only", () => {
    expect(windowPresets("CT").map(({ id }) => id)).toEqual([
      "soft-tissue",
      "lung",
      "bone",
      "brain",
    ]);
    expect(windowPresets("MR")).toEqual([]);
    expect(windowPresets(undefined)).toEqual([]);
  });
});

describe("pixelsFromRgba", () => {
  it("keeps one sample of grey pixels and drops alpha", () => {
    const rgba = Uint8Array.from([10, 10, 10, 255, 200, 200, 200, 0]);
    const decoded = pixelsFromRgba(rgba, 2, 1);
    expect(decoded.samples).toBe(1);
    expect([...decoded.pixels]).toEqual([10, 200]);
  });

  it("keeps RGB when any pixel has colour", () => {
    const rgba = Uint8Array.from([10, 10, 10, 255, 200, 100, 50, 255]);
    const decoded = pixelsFromRgba(rgba, 2, 1);
    expect(decoded.samples).toBe(3);
    expect([...decoded.pixels]).toEqual([10, 10, 10, 200, 100, 50]);
  });
});

describe("dicomCine", () => {
  it("places a cine loop's frames at its Frame Time", () => {
    expect(dicomCine({ frames: 4, frameTime: 100 })).toEqual({
      times: [0, 0.1, 0.2, 0.30000000000000004],
      duration: 0.4,
      timed: true,
    });
  });

  it("follows a Frame Time Vector of one value per frame", () => {
    const cine = dicomCine({ frames: 3, frameTimeVector: [0, 40, 60] });
    expect(cine.times).toEqual([0, 0.04, 0.1]);
    expect(cine.duration).toBeCloseTo(0.16);
    expect(cine.timed).toBe(true);
  });

  it("assumes a rate for untimed frames, and gives a still one frame", () => {
    const untimed = dicomCine({ frames: 3 });
    expect(untimed.timed).toBe(false);
    expect(untimed.times[1]).toBeCloseTo(1 / ASSUMED_FRAME_RATE);
    expect(dicomCine({})).toEqual({ times: [0], duration: 1 / ASSUMED_FRAME_RATE, timed: false });
  });
});

describe("isClip", () => {
  it("plays frames the instance does not place, and steps through placed ones", () => {
    expect(isClip({ frames: 227 })).toBe(true);
    expect(
      isClip({
        frames: 3,
        framePositions: [
          [0, 0, 0],
          [0, 0, 1],
          [0, 0, 2],
        ],
      }),
    ).toBe(false);
    expect(isClip({ frames: 1 })).toBe(false);
    expect(isClip(undefined)).toBe(false);
  });
});
