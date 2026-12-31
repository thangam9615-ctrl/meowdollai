async function telegram(env, method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    console.error("Telegram error:", result);
  }

  return result;
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function cleanMovieCaption(rawCaption, fileName = "") {
  let source = String(rawCaption || fileName || "");

  const blockedLines = [
    /join our/i,
    /subscribe/i,
    /follow us/i,
    /telegram channel/i,
    /whatsapp group/i,
    /for more movies/i,
    /contact admin/i,
    /request movies/i,
    /promotion/i,
    /t\.me\//i
  ];

  const lines = source
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !blockedLines.some(pattern => pattern.test(line)))
    .map(line => line
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/www\.\S+/gi, "")
      .replace(/t\.me\/\S+/gi, "")
      .replace(/@[A-Za-z0-9_]+/g, "")
      .trim()
    )
    .filter(Boolean);

  let cleaned = lines.join("\n");
  cleaned = cleaned.replace(/VENOM😈MOVIES/gi, "").trim();

  if (!cleaned) {
    cleaned = fileName || "Movie";
  }

  return cleaned.slice(0, 950) + "\n\nVENOM😈MOVIES";
}
function isForwardedMessage(message) {
  return Boolean(
    message.forward_origin ||
    message.forward_from ||
    message.forward_from_chat ||
    message.forward_sender_name
  );
}
function getMedia(message) {
  if (message.video) {
    return {
      media: message.video,
      fileType: "video"
    };
  }

  if (message.document) {
    return {
      media: message.document,
      fileType: "document"
    };
  }

  return null;
}

function getMovieDetails(caption, fileName) {
  const source = String(caption || fileName || "");
  const firstLine = source.split(/\r?\n/)[0].trim();
  const parts = firstLine.split("|");

  const movieName = (parts[0] || "")
    .replace(/\.[^/.]+$/, "")
    .trim();

  const aliases = parts
    .slice(1)
    .map(x => x.trim())
    .filter(Boolean);

  return { movieName, aliases };
}

async function saveMovie(env, message, movieName, aliases, fileId, fileType) {
  const saved = await env.DB.prepare(`
    INSERT INTO movies
      (movie_name, file_id, file_type, chat_id, message_id)
    VALUES (?, ?, ?, ?, ?)
  `).bind(
    movieName,
    fileId,
    fileType,
    String(message.chat.id),
    message.message_id
  ).run();

  const movieId = saved.meta.last_row_id;

  for (const alias of aliases) {
    await env.DB.prepare(`
      INSERT INTO movie_aliases (movie_id, alias)
      VALUES (?, ?)
    `).bind(movieId, alias).run();
  }

  return movieId;
}

async function updateMovieRecord(env, message) {
  const details = getMovieDetails(
    message.caption || "",
    ""
  );

  if (!details.movieName) return;

  const result = await env.DB.prepare(`
    SELECT id FROM movies
    WHERE chat_id = ? AND message_id = ?
    ORDER BY id DESC LIMIT 1
  `).bind(
    String(message.chat.id),
    message.message_id
  ).first();

  if (!result) return;

  await env.DB.prepare(`
    UPDATE movies SET movie_name = ? WHERE id = ?
  `).bind(details.movieName, result.id).run();

  await env.DB.prepare(`
    DELETE FROM movie_aliases WHERE movie_id = ?
  `).bind(result.id).run();

  for (const alias of details.aliases) {
    await env.DB.prepare(`
      INSERT INTO movie_aliases (movie_id, alias)
      VALUES (?, ?)
    `).bind(result.id, alias).run();
  }
}

async function tmdbSearch(env, query) {
  if (!env.TMDB_ACCESS_TOKEN) return [];

  const url = new URL("https://api.themoviedb.org/3/search/movie");
  url.searchParams.set("query", query);
  url.searchParams.set("include_adult", "false");

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${env.TMDB_ACCESS_TOKEN}`,
      accept: "application/json"
    }
  });

  if (!response.ok) {
    console.error("TMDB error:", response.status);
    return [];
  }

  const data = await response.json();
  return (data.results || []).slice(0, 5);
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("VenomAI Movie Bot is running!");
    }

    try {
      // Create tables if they do not already exist.
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS movie_aliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          movie_id INTEGER NOT NULL,
          alias TEXT NOT NULL
        )
      `).run();

      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS batch_uploads (
          chat_id TEXT PRIMARY KEY,
          movie_name TEXT NOT NULL,
          aliases TEXT DEFAULT '[]'
        )
      `).run();

      // Add columns to the existing movies table.
      // These ALTER statements are safe to retry if the columns already exist.
      try {
        await env.DB.prepare(
          "ALTER TABLE movies ADD COLUMN chat_id TEXT"
        ).run();
      } catch (e) {}

      try {
        await env.DB.prepare(
          "ALTER TABLE movies ADD COLUMN message_id INTEGER"
        ).run();
      } catch (e) {}

      const update = await request.json();

      // Handle edited captions.
      const editedMessage =
        update.edited_message ||
        update.edited_channel_post;

      if (editedMessage) {
        const editChatId = String(editedMessage.chat.id);

        const allowed = (env.MOVIE_GROUP_IDS || "")
          .split(",")
          .map(x => x.trim())
          .filter(Boolean);

        if (allowed.includes(editChatId)) {
          await updateMovieRecord(env, editedMessage);
        }

        return new Response("OK");
      }

      const message =
        update.message ||
        update.channel_post;

      if (!message) {
        return new Response("OK");
      }

      const chatId = String(message.chat.id);

      const allowedGroupIds = (env.MOVIE_GROUP_IDS || "")
        .split(",")
        .map(id => id.trim())
        .filter(Boolean);

      console.log("CHAT CHECK:", chatId, allowedGroupIds);

      if (!allowedGroupIds.includes(chatId)) {
        return new Response("OK");
      }

      // Welcome new members.
      if (message.new_chat_members) {
        for (const member of message.new_chat_members) {
          if (member.is_bot) continue;

          const name = [
            member.first_name,
            member.last_name
          ].filter(Boolean).join(" ") || "Friend";

          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text:
              `🎉 Welcome ${name}!\n\n` +
              "Movie Group-க்கு உங்களை அன்புடன் வரவேற்கிறோம்! ❤️"
          });
        }
      }

      // Ignore slash commands, except our batch commands.
      if (message.text && message.text.startsWith("/")) {
        const command = message.text.trim();

        if (command.startsWith("/batch ")) {
          const batchTitle = command
            .replace(/^\/batch\s+/i, "")
            .trim();

          const details = getMovieDetails(batchTitle, "");

          if (!details.movieName) {
            await telegram(env, "sendMessage", {
              chat_id: chatId,
              text: "Batch Upload தொடங்க Movie பெயரைத் தரவும். Example: /batch Master"
            });
            return new Response("OK");
          }

          await env.DB.prepare(`
            INSERT OR REPLACE INTO batch_uploads
              (chat_id, movie_name, aliases)
            VALUES (?, ?, ?)
          `).bind(
            chatId,
            details.movieName,
            JSON.stringify(details.aliases)
          ).run();

          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text:
              `✅ Batch Upload Started: ${details.movieName}\n\n` +
              "இப்போது caption இல்லாமல் பல Files அனுப்பலாம்.\n" +
              "முடிந்ததும் /stop அனுப்புங்கள்."
          });

          return new Response("OK");
        }

        if (command === "/stop") {
          const active = await env.DB.prepare(`
            SELECT movie_name FROM batch_uploads WHERE chat_id = ?
          `).bind(chatId).first();

          await env.DB.prepare(`
            DELETE FROM batch_uploads WHERE chat_id = ?
          `).bind(chatId).run();

          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: active
              ? `✅ Batch Upload முடிந்தது: ${active.movie_name}`
              : "Batch Upload இப்போது இயங்கவில்லை."
          });

          return new Response("OK");
        }

        // All other slash commands are ignored.
        return new Response("OK");
      }

      const mediaInfo = getMedia(message);
      console.log("MESSAGE DEBUG:", {
  hasVideo: Boolean(message.video),
  hasDocument: Boolean(message.document),
  forwardOrigin: Boolean(message.forward_origin),
  forwardFrom: Boolean(message.forward_from),
  forwardFromChat: Boolean(message.forward_from_chat),
  forwardSenderName: Boolean(message.forward_sender_name)
});

      // Caption Cleaner for forwarded movie files.
if (mediaInfo && isForwardedMessage(message)) {
  const fileName = mediaInfo.media.file_name || "";

  const cleanedCaption = cleanMovieCaption(
    message.caption || "",
    fileName
  );

  console.log("FORWARD DETECTED:", {
    messageId: message.message_id,
    mediaType: mediaInfo.fileType,
    hasForwardOrigin: Boolean(message.forward_origin),
    hasForwardFrom: Boolean(message.forward_from),
    hasForwardFromChat: Boolean(message.forward_from_chat),
    hasForwardSenderName: Boolean(message.forward_sender_name)
  });

  const copied = await telegram(env, "copyMessage", {
    chat_id: chatId,
    from_chat_id: chatId,
    message_id: message.message_id,
    caption: cleanedCaption
  });

  console.log("COPY RESULT:", copied);

  if (copied.ok && copied.result) {
    const newMessageId = copied.result.message_id;

    const copiedDetails = getMovieDetails(
      cleanedCaption,
      fileName
    );

    await saveMovie(
      env,
      {
        chat: { id: chatId },
        message_id: newMessageId
      },
      copiedDetails.movieName || fileName || "Movie",
      copiedDetails.aliases,
      mediaInfo.media.file_id,
      mediaInfo.fileType
    );

    console.log("CLEANED MOVIE SAVED:", newMessageId);

  } else {
    console.error("CAPTION CLEANER FAILED:", copied);
  }

  return new Response("OK");
}

      // Movie upload and batch upload.
      if (mediaInfo) {
        const batch = await env.DB.prepare(`
          SELECT movie_name, aliases
          FROM batch_uploads
          WHERE chat_id = ?
        `).bind(chatId).first();

        const fileName = mediaInfo.media.file_name || "";
        let movieName;
        let aliases;

        if (batch && !(message.caption || "").trim()) {
          movieName = batch.movie_name;
          aliases = JSON.parse(batch.aliases || "[]");
        } else {
          const details = getMovieDetails(
            message.caption || "",
            fileName
          );

          movieName = details.movieName;
          aliases = details.aliases;
        }

        if (!movieName) {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text:
              "Movie name missing. Please add a caption or filename.\n" +
              "Batch Upload-க்கு /batch MovieName பயன்படுத்துங்கள்."
          });

          return new Response("OK");
        }

        await saveMovie(
          env,
          message,
          movieName,
          aliases,
          mediaInfo.media.file_id,
          mediaInfo.fileType
        );

        await telegram(env, "sendMessage", {
          chat_id: chatId,
          text: `✅ Saved: ${movieName}`
        });

        return new Response("OK");
      }

      // Text messages and movie search.
      if (message.text) {
        const query = message.text.trim();
        const greetingText = normalizeText(query);

        if (
          ["hi", "hello", "hey", "வணக்கம்", "வணக்கம", "ஹாய்"]
            .includes(greetingText)
        ) {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text:
              "வணக்கம் நண்பரே! ❤️\n\n" +
              "Movie பெயரை அனுப்புங்கள். உங்களுக்குத் தேவையான Movie இருந்தால் அனுப்புகிறேன். 🎬"
          });

          return new Response("OK");
        }

        const searchText = normalizeText(query);

        await telegram(env, "sendMessage", {
          chat_id: chatId,
          text: `Search received: ${searchText}`
        });

        if (!searchText) {
          return new Response("OK");
        }

        const allMovies = await env.DB.prepare(`
          SELECT
            m.id,
            m.movie_name,
            m.file_id,
            m.file_type,
            a.alias
          FROM movies m
          LEFT JOIN movie_aliases a
            ON a.movie_id = m.id
          ORDER BY m.id DESC
        `).all();

        const matchedMovies = new Map();

        for (const movie of allMovies.results) {
          const movieName = normalizeText(movie.movie_name);
          const aliasName = normalizeText(movie.alias);

          const movieMatches = movieName.includes(searchText);
          const aliasMatches = aliasName.includes(searchText);

          if (movieMatches || aliasMatches) {
            const displayName =
              aliasMatches && !movieMatches
                ? movie.alias
                : movie.movie_name;

            if (!matchedMovies.has(movie.file_id)) {
              matchedMovies.set(movie.file_id, {
                ...movie,
                display_name: displayName
              });
            }
          }
        }

        const results = Array.from(matchedMovies.values());

        if (!results.length) {
          // Ask TMDB for possible title/year corrections.
          const tmdbResults = await tmdbSearch(env, query);

          if (tmdbResults.length) {
            const suggestions = tmdbResults.map(movie => {
              const year = movie.release_date
                ? movie.release_date.slice(0, 4)
                : "Year தெரியவில்லை";

              return `• ${movie.title} (${year})`;
            });

            await telegram(env, "sendMessage", {
              chat_id: chatId,
              text:
                "இந்த Movie பெயருக்கு சில சரியான பெயர் பரிந்துரைகள் கிடைத்துள்ளன:\n\n" +
                suggestions.join("\n") +
                "\n\nசரியான பெயர் அல்லது பெயர் + Year-ஐ மீண்டும் அனுப்புங்கள். 🎬"
            });

            return new Response("OK");
          }

          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Sorry! இந்த Movie நமது Database-ல் கிடைக்கவில்லை. 😔"
          });

          return new Response("OK");
        }

        const username = message.from?.username;

        for (const movie of results) {
          const method =
            movie.file_type === "video"
              ? "sendVideo"
              : "sendDocument";

          const mediaField =
            movie.file_type === "video"
              ? "video"
              : "document";

          const fileCaption = username
            ? `@${username}\n${movie.display_name}`
            : movie.display_name;

          const sendData = {
            chat_id: chatId,
            [mediaField]: movie.file_id,
            caption: fileCaption
          };

          if (username) {
            sendData.caption_entities = [
              {
                type: "mention",
                offset: 0,
                length: username.length + 1
              }
            ];
          }

          await telegram(env, method, sendData);
        }
      }

      return new Response("OK");

    } catch (error) {
      console.error("Worker error:", error);

      return new Response("Error", {
        status: 500
      });
    }
  }
};
