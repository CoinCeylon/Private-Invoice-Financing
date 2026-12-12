"""Turn an uploaded PDF or image into text.

Digital PDFs use their text layer. Scanned PDFs and images go through
Tesseract OCR, and the mean word confidence is reported so low-quality scans
can be flagged for review.
"""
from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Literal

import numpy as np
import pdfplumber
import pytesseract
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_PAGES = 5
MIN_TEXT_CHARS = 30  # a PDF page with less text than this is treated as a scan
OCR_DPI = 300
OCR_WIDTH = 1600  # narrower images are upscaled to this width for OCR
MAX_OCR_SCALE = 4.0
# Pixel budget for any decoded image or rendered page, before and after scaling.
# An A4 page at 300 DPI is about 8.7 million pixels.
MAX_PIXELS = 40_000_000
MAX_ASPECT = 20  # long side / short side; invoices and slips are far below this
IMAGE_FORMATS = ["PNG", "JPEG"]

# Pillow's own decompression-bomb check, as a second line behind check_pixels.
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


class UnsupportedDocument(Exception):
    """The file is not a PDF or an image we can read."""


class DocumentTooLarge(UnsupportedDocument):
    """The image or page would need more pixels than the service allows."""


def check_pixels(width: float, height: float) -> None:
    """Refuse dimensions that would decode or render into an oversized bitmap."""
    if width < 1 or height < 1:
        raise UnsupportedDocument("The document has an empty page or image.")
    if width * height > MAX_PIXELS or max(width, height) / min(width, height) > MAX_ASPECT:
        raise DocumentTooLarge("The page or image is too large to read. Upload a normal-sized scan.")


def open_image(data: bytes) -> Image.Image:
    """Open a PNG or JPEG upload, checking its size from the header before decoding."""
    try:
        image = Image.open(io.BytesIO(data), formats=IMAGE_FORMATS)
        check_pixels(*image.size)
        image.load()
    except DocumentTooLarge:
        raise
    except Image.DecompressionBombError as exc:
        raise DocumentTooLarge("The page or image is too large to read. Upload a normal-sized scan.") from exc
    except (UnidentifiedImageError, OSError) as exc:
        raise UnsupportedDocument("Upload a PDF, PNG or JPEG file.") from exc
    return image


def render_page(page: "pdfplumber.page.Page", dpi: int) -> Image.Image:
    """Rasterise a PDF page after checking that the bitmap stays within budget."""
    scale = dpi / 72
    check_pixels(float(page.width) * scale, float(page.height) * scale)
    return page.to_image(resolution=dpi).original


@dataclass
class DocumentText:
    text: str
    source: Literal["pdf_text", "ocr", "mixed"]
    pages: int
    ocr_confidence: float | None  # mean Tesseract word confidence, 0-100


def _normalize(text: str) -> str:
    return (
        text.replace(" ", " ")
        .replace("–", "-")
        .replace("—", "-")
        .replace("’", "'")
    )


def _skew_angle(image: Image.Image, max_angle: float = 6.0, step: float = 0.5) -> float:
    """Estimate how far a scan is tilted, using the projection-profile method:
    text lines are sharpest (row sums vary most) when the page is straight."""
    small = image.copy()
    small.thumbnail((800, 800))
    ink = ImageOps.invert(small).point(lambda v: 255 if v > 100 else 0)
    best_angle, best_score = 0.0, -1.0
    angle = -max_angle
    while angle <= max_angle + 1e-9:
        rows = np.asarray(ink.rotate(angle, fillcolor=0), dtype=np.float32).sum(axis=1)
        score = float(np.var(np.diff(rows)))
        if score > best_score:
            best_angle, best_score = angle, score
        angle += step
    return best_angle


def _prepare(image: Image.Image) -> Image.Image:
    check_pixels(*image.size)
    image = ImageOps.exif_transpose(image).convert("L")
    if image.width < OCR_WIDTH:  # small images OCR badly; upscale, within limits
        scale = min(OCR_WIDTH / image.width, MAX_OCR_SCALE)
        size = (round(image.width * scale), round(image.height * scale))
        check_pixels(*size)
        image = image.resize(size, Image.Resampling.LANCZOS)
    image = ImageOps.autocontrast(image)
    angle = _skew_angle(image)
    if abs(angle) >= 0.5:  # straighten tilted phone photos and scans
        image = image.rotate(angle, expand=True, fillcolor=255, resample=Image.Resampling.BICUBIC)
    return image


def ocr_image(image: Image.Image) -> tuple[str, float | None]:
    """OCR one image. Returns text with original line breaks and mean confidence."""
    data = pytesseract.image_to_data(
        _prepare(image), config="--psm 4", output_type=pytesseract.Output.DICT
    )
    lines: dict[tuple[int, int, int], list[str]] = {}
    confidences: list[float] = []
    for i, word in enumerate(data["text"]):
        if not word.strip():
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        lines.setdefault(key, []).append(word)
        conf = float(data["conf"][i])
        if conf >= 0:
            confidences.append(conf)
    text = "\n".join(" ".join(words) for _, words in sorted(lines.items()))
    mean = round(sum(confidences) / len(confidences), 1) if confidences else None
    return text, mean


def read_document(data: bytes) -> DocumentText:
    if data[:5] == b"%PDF-":
        return _read_pdf(data)
    text, conf = ocr_image(open_image(data))
    return DocumentText(_normalize(text), "ocr", 1, conf)


def _read_pdf(data: bytes) -> DocumentText:
    texts: list[str] = []
    confidences: list[float] = []
    used_text_layer = used_ocr = False
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        pages = pdf.pages[:MAX_PAGES]
        for page in pages:
            page_text = page.extract_text() or ""
            if len(page_text.strip()) >= MIN_TEXT_CHARS:
                texts.append(page_text)
                used_text_layer = True
            else:
                text, conf = ocr_image(render_page(page, OCR_DPI))
                texts.append(text)
                used_ocr = True
                if conf is not None:
                    confidences.append(conf)
        page_count = len(pages)
    source = "mixed" if used_text_layer and used_ocr else ("ocr" if used_ocr else "pdf_text")
    conf = round(sum(confidences) / len(confidences), 1) if confidences else None
    return DocumentText(_normalize("\n".join(texts)), source, page_count, conf)
