export async function imageBytes(bot, fileId) {
  const url = new URL(await bot.getFileLink(fileId));
  if (url.protocol !== "https:" || url.hostname !== "api.telegram.org")
    throw Error("Ungültiger Datei-Endpunkt.");
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Foto konnte nicht geladen werden.");
  let size = 0;
  const parts = [];
  for await (const part of response.body) {
    size += part.length;
    if (size > 2000000) throw Error("Foto ist zu groß.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
