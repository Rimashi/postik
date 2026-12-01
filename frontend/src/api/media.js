import { request } from './client.js';

export async function uploadImage(file, postId = null) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
        throw new Error('Допустимы только JPEG, PNG и WebP');
    if (file.size > 5 * 1024 * 1024) throw new Error('Файл больше 5 МБ');
    const result = await request(postId ? `/uploads?post_id=${Number(postId)}` : '/uploads', {
        method: 'POST', rawBody: file, headers: {'Content-Type': file.type},
    });
    return result.url;
}

// Старые черновики могли содержать локальные изображения в data: URL.
export async function uploadDataImage(value, postId = null) {
    const blob = await (await fetch(value)).blob();
    return uploadImage(blob, postId);
}
