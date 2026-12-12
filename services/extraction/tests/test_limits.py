"""Uploads that would decode or render into huge bitmaps are refused before any
pixels are allocated, on the OCR path and on the Gemini path."""
from __future__ import annotations

import io
import struct
import zlib

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import _gemini_images, app
from app.text import MAX_PIXELS, DocumentTooLarge, UnsupportedDocument, check_pixels, read_document

client = TestClient(app)


def _png_header_only(width: int, height: int) -> bytes:
    """A PNG whose header claims the given size. Pillow reads the size without decoding."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"")) + chunk(b"IEND", b"")


def _blank_pdf(width_pt: float, height_pt: float) -> bytes:
    """A one-page PDF with no text layer, so the service would treat it as a scan."""
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width_pt} {height_pt}] >>".encode(),
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        out.write(f"{offset:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


def _png(width: int, height: int) -> bytes:
    output = io.BytesIO()
    Image.new("L", (width, height), 255).save(output, format="PNG")
    return output.getvalue()


def _post_slip(data: bytes, name: str):
    return client.post("/extract/slip", files={"file": (name, data, "application/octet-stream")})


def test_check_pixels_allows_a4_scan_and_refuses_oversize():
    check_pixels(2480, 3508)  # A4 at 300 DPI
    with pytest.raises(DocumentTooLarge):
        check_pixels(10_000, MAX_PIXELS // 10_000 + 1)
    with pytest.raises(DocumentTooLarge):
        check_pixels(10, 200_000)  # extreme aspect ratio


@pytest.mark.parametrize(
    "data,name",
    [
        pytest.param(_png_header_only(10, 200_000), "narrow.png", id="narrow-tall-image"),
        pytest.param(_png_header_only(13_000, 13_000), "wide.png", id="decompression-bomb-image"),
        pytest.param(_blank_pdf(14_400, 14_400), "huge.pdf", id="huge-pdf-page"),
        pytest.param(_blank_pdf(1, 14_400), "sliver.pdf", id="sliver-pdf-page"),
    ],
)
def test_oversized_uploads_are_refused_with_413(data: bytes, name: str):
    response = _post_slip(data, name)
    assert response.status_code == 413
    assert "too large" in response.json()["detail"]


def test_other_image_formats_are_refused():
    output = io.BytesIO()
    Image.new("L", (100, 100), 255).save(output, format="GIF")
    with pytest.raises(UnsupportedDocument):
        read_document(output.getvalue())


def test_gemini_images_handles_png_and_refuses_oversize():
    pages = _gemini_images(_png(200, 300))
    assert len(pages) == 1 and pages[0][:2] == b"\xff\xd8"  # one JPEG
    with pytest.raises(DocumentTooLarge):
        _gemini_images(_blank_pdf(14_400, 14_400))
    with pytest.raises(DocumentTooLarge):
        _gemini_images(_png_header_only(10, 200_000))
