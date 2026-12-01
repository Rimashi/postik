"""Small public image store; uploaded bytes are decoded and re-encoded."""

from io import BytesIO
import os
from pathlib import Path
import re
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from starlette.concurrency import run_in_threadpool

from .auth import require_write, current_identity
from .database import get_db
from . import models
from sqlalchemy.orm import Session

router = APIRouter(prefix="/api/v1/uploads", tags=["media"])
MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 12_000_000
MAX_SIDE = 4096
TYPES = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
FILENAME = re.compile(r"[a-f0-9]{32}\.webp\Z")
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", str(Path(__file__).resolve().parents[1] / "uploads")))


def store_image(raw: bytes, expected_format: str, post_id: int | None = None) -> str:
    """Reject non-images and oversized/animated files; remove original metadata."""
    try:
        with Image.open(BytesIO(raw), formats=list(TYPES.values())) as source:
            if source.format != expected_format:
                raise HTTPException(415, "Формат файла не соответствует Content-Type")
            if source.width * source.height > MAX_PIXELS or max(source.size) > MAX_SIDE:
                raise HTTPException(413, "Изображение слишком большое (до 4096 px и 12 Мп)")
            if getattr(source, "n_frames", 1) != 1:
                raise HTTPException(415, "Анимированные изображения не поддерживаются")
            source.load()
            oriented = ImageOps.exif_transpose(source)
            pixels = oriented.convert(
                "RGBA" if "A" in oriented.getbands() or "transparency" in oriented.info else "RGB"
            )
            pixels.info.clear()
            out = BytesIO()
            pixels.save(out, format="WEBP", quality=85, method=3)
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(415, "Некорректное изображение") from None
    if out.tell() > MAX_BYTES:
        raise HTTPException(413, "Изображение после обработки превышает 5 МБ")
    name = f"{uuid4().hex}.webp"
    try:
        directory = UPLOAD_DIR if post_id is None else UPLOAD_DIR / "private" / str(post_id)
        directory.mkdir(parents=True, exist_ok=True)
        # An exclusive temporary file prevents a partial image from being served.
        tmp = directory / (name + ".tmp")
        try:
            with tmp.open("xb") as f:
                f.write(out.getbuffer())
            tmp.replace(directory / name)
        finally:
            tmp.unlink(missing_ok=True)
    except OSError:
        raise HTTPException(503, "Хранилище изображений недоступно") from None
    prefix = "" if post_id is None else f"private/{post_id}/"
    return f"/api/v1/uploads/{prefix}{name}"


@router.post("", status_code=201)
async def upload_image(
    request: Request,
    post_id: int | None = None,
    user=Depends(require_write),
    db: Session = Depends(get_db),
):
    if post_id is not None:
        from .workflow import EDITABLE, work_post

        post = work_post(db, post_id, user, lock=True)
        if post.status not in EDITABLE:
            raise HTTPException(409, "Материал недоступен для редактирования")
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media_type not in TYPES:
        raise HTTPException(415, "Допустимы только JPEG, PNG и WebP")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "Файл больше 5 МБ")
        raw.extend(chunk)
    url = await run_in_threadpool(store_image, bytes(raw), TYPES[media_type], post_id)
    return {"url": url}


@router.get("/{name}")
def read_image(name: str):
    if not FILENAME.fullmatch(name) or not (UPLOAD_DIR / name).is_file():
        raise HTTPException(404, "Изображение не найдено")
    return FileResponse(
        UPLOAD_DIR / name,
        media_type="image/webp",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400"},
    )


@router.get("/private/{post_id}/{name}")
def read_work_image(post_id: int, name: str, request: Request, db: Session = Depends(get_db)):
    from .workflow import participant

    post = db.get(models.Post, post_id)
    if post is None or not FILENAME.fullmatch(name):
        raise HTTPException(404, "Изображение не найдено")
    url = f"/api/v1/uploads/private/{post_id}/{name}"
    # Unattached files and private materials are never anonymously accessible.
    public = (
        post.status == "published"
        and not post.is_hidden
        and (post.cover_url == url or url in post.content_md)
    )
    if not public:
        try:
            user, _ = current_identity(request, db)
        except HTTPException:
            raise HTTPException(404, "Изображение не найдено") from None
        if not participant(post, user, db):
            raise HTTPException(404, "Изображение не найдено")
    path = UPLOAD_DIR / "private" / str(post_id) / name
    if not path.is_file():
        raise HTTPException(404, "Изображение не найдено")
    return FileResponse(
        path,
        media_type="image/webp",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
    )
