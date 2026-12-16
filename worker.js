
async function telegram(env, method, data) {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Movie Bot is running!");
    }

    try {
      const update = await request.json();
      console.log("Update received:", Object.keys(update));

      // Channel posts and group messages
      const message = update.channel_post || update.message;

      if (!message) {
        return new Response("OK");
      }

      const chatId = message.chat.id;

      // Save uploaded or forwarded movie files
      const media = message.video || message.document;

      if (media) {
        const fileId = media.file_id;
        const fileType = message.video ? "video" : "document";

        const fileName = media.file_name || "";
        const caption = message.caption || "";

        const movieName = (caption || fileName)
  .split(/\r?\n/)[0]
  .replace(/\.[^/.]+$/, "")
  .replace(/^[^a-zA-Z0-9]+/, "")
  .trim();

        if (movieName) {
          await env.DB.prepare(
            `INSERT INTO movies (movie_name, file_id, file_type)
             VALUES (?, ?, ?)`
          ).bind(movieName, fileId, fileType).run();

          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: `✅ Saved: ${movieName}`
          });
        } else {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Movie name missing. Please add a caption or filename."
          });
        }

        return new Response("OK");
      }

      // Search movies by text
      if (message.text) {
        const query = message.text.trim();

        if (query === "/start") {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Welcome! 🎬 Send a movie name to search."
          });
          return new Response("OK");
        }

        if (query.startsWith("/")) {
          return new Response("OK");
        }

        

const searchText = query
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim()
  .replace(/\s+/g, " ");

if (!searchText) {
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: "Please enter a valid movie name."
  });
  return new Response("OK");
}

const results = await env.DB.prepare(
  
SELECT
  m.movie_name,
  m.file_id,
  m.file_type,
  CASE
    WHEN ${movieExpression} LIKE ?
    THEN m.movie_name
    ELSE COALESCE(
      (
        SELECT a.alias
        FROM movie_aliases a
        WHERE a.movie_id = m.id
          AND ${aliasExpression} LIKE ?
        LIMIT 1
      ),
      m.movie_name
    )
  END AS display_name
FROM movies m
WHERE ${movieExpression} LIKE ?
   OR EXISTS (
     SELECT 1
     FROM movie_aliases a
     WHERE a.movie_id = m.id
       AND ${aliasExpression} LIKE ?
   )
ORDER BY m.id DESC
).bind(
  `%${searchText}%`,
  `%${searchText}%`,
  `%${searchText}%`,
  `%${searchText}%`
).all();



        if (!results.results.length) {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Sorry! Movie not found. 😔"
          });
          return new Response("OK");
        }

        for (const movie of results.results) {
          const method = movie.file_type === "video"
            ? "sendVideo"
            : "sendDocument";

          await telegram(env, method, {
            chat_id: chatId,
            [movie.file_type === "video" ? "video" : "document"]: movie.file_id,
            caption: movie.movie_name
          });
        }
      }

      return new Response("OK");
    } catch (error) {
      console.error("Worker error:", error);
      return new Response("Error", { status: 500 });
    }
  }
};
