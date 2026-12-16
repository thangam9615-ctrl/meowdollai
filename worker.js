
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

      // New movie uploaded to the channel
      const post = update.channel_post;

      if (post) {
        const media = post.video || post.document;

        if (media) {
          const fileId = media.file_id;
          const fileType = post.video ? "video" : "document";

          const fileName = media.file_name || "";
          const caption = post.caption || "";
          const movieName = (caption || fileName)
            .replace(/\.[^/.]+$/, "")
            .trim();

          if (movieName) {
            await env.DB.prepare(
              `INSERT INTO movies (movie_name, file_id, file_type)
               VALUES (?, ?, ?)`
            ).bind(movieName, fileId, fileType).run();
          }
        }

        return new Response("OK");
      }

      // Movie search from a user or group
      const message = update.message;

      if (message?.text) {
        const chatId = message.chat.id;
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

        const results = await env.DB.prepare(
          console.log("TELEGRAM UPDATE:", JSON.stringify(update));
          `SELECT movie_name, file_id, file_type
           FROM movies
           WHERE lower(movie_name) LIKE lower(?)
           ORDER BY id DESC
           LIMIT 5`
        ).bind(`%${query}%`).all();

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
      return new Response("Error", { status: 500 });
    }
  }
};
