const claimPanel = document.getElementById("claim-panel");
const claimInput = document.getElementById("claim-passcode");
const claimButton = document.getElementById("claim-button");
const claimStatus = document.getElementById("claim-status");

const uploadPanel = document.getElementById("upload-panel");
const dropzone = document.getElementById("rom-dropzone");
const fileInput = document.getElementById("rom-file");
const selectedFileLabel = document.getElementById("selected-file-name");
const titleInput = document.getElementById("rom-title");
const systemSelect = document.getElementById("rom-system");
const genreInput = document.getElementById("rom-genre");
const passcodeInput = document.getElementById("upload-passcode");
const uploadButton = document.getElementById("upload-button");
const uploadProgress = document.getElementById("upload-progress");
const uploadProgressBar = document.getElementById("upload-progress-bar");
const uploadStatus = document.getElementById("upload-status");

const storageList = document.getElementById("storage-list");
const storageNote = document.getElementById("storage-note");

let sessionPasscode = "";
let selectedFile = null;
let storageType = "local";
let maxUploadBytes = 1024 * 1024 * 1024;

function escapeHtml(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function inferSystem(filename) {
  const clean = String(filename || "").toLowerCase();
  const ext = clean.split(".").pop();
  if (["nes", "fds", "unif", "unf"].includes(ext)) return "nes";
  if (["smc", "fig", "sfc", "swc", "gd3", "gd7", "dx2", "bsx"].includes(ext)) return "snes";
  if (["gb", "gbc"].includes(ext)) return "gb";
  if (ext === "gba") return "gba";
  if (["z64", "n64", "v64"].includes(ext)) return "n64";
  if (ext === "nds") return "nds";
  if (["md", "gen", "smd", "sg"].includes(ext)) return "segaMD";
  if (["bin", "cue", "chd", "pbp", "iso"].includes(ext)) return "psx";
  if (ext === "zip") return "arcade";
  return "";
}

function formatTitle(filename) {
  const base = String(filename || "").replace(/\.[^.]+$/, "");
  return base
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s*\[[^\]]*\]/g, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function setBanner(el, text, type = "") {
  if (!el) return;
  el.textContent = text;
  el.className = type ? `status-banner ${type}` : "status-banner";
}

function setProgress(percent) {
  if (!uploadProgress || !uploadProgressBar) return;
  if (percent === null) {
    uploadProgress.hidden = true;
    uploadProgressBar.style.width = "0%";
    return;
  }
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  uploadProgress.hidden = false;
  uploadProgressBar.style.width = `${clamped}%`;
}

function handleFileSelection(file) {
  if (!file) return;
  selectedFile = file;
  selectedFileLabel.textContent = `${file.name} (${formatBytes(file.size)})`;
  if (!titleInput.value.trim()) {
    titleInput.value = formatTitle(file.name);
  }
  const detected = inferSystem(file.name);
  if (detected) {
    systemSelect.value = detected;
  }
}

function uploadWithXhr(url, method, body, headers = {}, onProgress = null) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [key, value] of Object.entries(headers)) {
      if (value !== undefined && value !== null) {
        xhr.setRequestHeader(key, String(value));
      }
    }
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && typeof onProgress === "function") {
        onProgress((event.loaded / event.total) * 100, event.loaded, event.total);
      }
    });
    xhr.addEventListener("load", () => {
      resolve({ status: xhr.status, responseText: xhr.responseText });
    });
    xhr.addEventListener("error", () => {
      reject(new Error("NETWORK_OR_CORS"));
    });
    xhr.addEventListener("abort", () => {
      reject(new Error("ABORTED"));
    });
    xhr.send(body);
  });
}

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput.click();
  }
});

dropzone.addEventListener("dragover", (event) => {
  event.preventDefault();
  dropzone.classList.add("dragover");
});

dropzone.addEventListener("dragleave", () => {
  dropzone.classList.remove("dragover");
});

dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  dropzone.classList.remove("dragover");
  const file = event.dataTransfer?.files?.[0];
  handleFileSelection(file);
});

fileInput.addEventListener("change", () => {
  handleFileSelection(fileInput.files?.[0]);
});

async function refreshStorageList() {
  try {
    const res = await fetch("/api/games");
    if (!res.ok) throw new Error("Failed");
    const data = await res.json();
    const games = Array.isArray(data.games) ? data.games : [];

    if (!data.storageAvailable) {
      storageNote.textContent =
        "Backblaze B2 / S3 storage is not configured yet. Add S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY to enable 1 GB uploads.";
      storageList.innerHTML = "";
      return;
    }

    if (data.storageType === "s3") {
      storageNote.textContent = "Connected to Backblaze B2 / S3 storage (up to 1 GB per ROM).";
    } else if (data.storageType === "r2") {
      storageNote.textContent = "Connected to Cloudflare R2 ROM storage.";
    } else {
      storageNote.textContent = "Connected to local ROM storage.";
    }

    if (games.length === 0) {
      storageList.innerHTML = `<p class="page-subtitle">No ROMs uploaded to storage yet.</p>`;
      return;
    }

    storageList.innerHTML = games
      .map((game) => {
        const sizeLabel = formatBytes(game.size);
        const metaText = sizeLabel
          ? `${escapeHtml(game.console)} · ${escapeHtml(sizeLabel)} · ${escapeHtml(game.key)}`
          : `${escapeHtml(game.console)} · ${escapeHtml(game.key)}`;
        return `
          <div class="storage-row">
            <div class="storage-row-info">
              <div class="storage-row-title">${escapeHtml(game.title)}</div>
              <div class="storage-row-meta">${metaText}</div>
            </div>
            <div class="storage-row-actions">
              <a class="button" href="play.html?id=${encodeURIComponent(game.id)}&system=${encodeURIComponent(game.system)}">Play Now</a>
              <button class="button button-danger" type="button" data-delete-key="${escapeHtml(game.key)}">Remove</button>
            </div>
          </div>
        `;
      })
      .join("");

    storageList.querySelectorAll("[data-delete-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const key = btn.getAttribute("data-delete-key");
        const code = passcodeInput.value.trim() || sessionPasscode;
        if (!code) {
          setBanner(uploadStatus, "Enter the upload passcode above to remove a ROM.", "error");
          passcodeInput.focus();
          return;
        }
        btn.disabled = true;
        try {
          const delRes = await fetch(`/api/roms/${encodeURIComponent(key)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${code}` }
          });
          const payload = await delRes.json();
          if (!delRes.ok) {
            setBanner(uploadStatus, payload.error || "Could not remove ROM.", "error");
            btn.disabled = false;
            return;
          }
          sessionPasscode = code;
          setBanner(uploadStatus, `Removed ${key} from storage.`, "success");
          await refreshStorageList();
        } catch {
          setBanner(uploadStatus, "Network error while removing ROM.", "error");
          btn.disabled = false;
        }
      });
    });
  } catch {
    storageNote.textContent = "Could not load storage list.";
  }
}

async function initUploadPage() {
  try {
    const res = await fetch("/api/admin/status");
    const status = await res.json();
    storageType = status.storageType || "local";
    if (Number.isFinite(Number(status.maxUploadBytes)) && Number(status.maxUploadBytes) > 0) {
      maxUploadBytes = Number(status.maxUploadBytes);
    }

    if (!status.storageAvailable) {
      claimPanel.hidden = true;
      uploadPanel.hidden = false;
      uploadButton.disabled = true;
      setBanner(
        uploadStatus,
        "Live browser upload needs Backblaze B2 / S3 secrets configured in Wrangler (or local server mode). Without cloud storage, drop ROMs under 25 MB into roms/ before deploying.",
        "error"
      );
      await refreshStorageList();
      return;
    }

    if (!status.configured) {
      claimPanel.hidden = false;
      uploadPanel.hidden = true;
    } else {
      claimPanel.hidden = true;
      uploadPanel.hidden = false;
    }
  } catch {
    claimPanel.hidden = true;
    uploadPanel.hidden = false;
  }

  await refreshStorageList();
}

claimButton.addEventListener("click", async () => {
  const code = claimInput.value.trim();
  if (code.length < 4) {
    setBanner(claimStatus, "Passcode must be at least 4 characters.", "error");
    return;
  }

  claimButton.disabled = true;
  try {
    const res = await fetch("/api/admin/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: code })
    });
    const payload = await res.json();
    if (!res.ok) {
      setBanner(claimStatus, payload.error || "Could not save passcode.", "error");
      claimButton.disabled = false;
      return;
    }
    sessionPasscode = code;
    passcodeInput.value = code;
    claimPanel.hidden = true;
    uploadPanel.hidden = false;
    setBanner(uploadStatus, "Upload passcode saved! You can now upload ROMs.", "success");
  } catch {
    setBanner(claimStatus, "Network error while saving passcode.", "error");
    claimButton.disabled = false;
  }
});

async function uploadViaPresignedS3(code, file) {
  setBanner(uploadStatus, `Preparing direct upload for ${file.name}...`);
  const presignRes = await fetch("/api/roms/presign", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${code}`
    },
    body: JSON.stringify({ filename: file.name, size: file.size })
  });
  const presignPayload = await presignRes.json();
  if (!presignRes.ok) {
    throw new Error(presignPayload.error || "Could not start presigned upload.");
  }

  setProgress(0);
  let putRes;
  try {
    putRes = await uploadWithXhr(
      presignPayload.uploadUrl,
      "PUT",
      file,
      { "Content-Type": "application/octet-stream" },
      (pct, loaded, total) => {
        setProgress(pct);
        setBanner(
          uploadStatus,
          `Uploading ${file.name} (${Math.round(pct)}% · ${formatBytes(loaded)} / ${formatBytes(total)})...`
        );
      }
    );
  } catch (err) {
    if (err && err.message === "NETWORK_OR_CORS") {
      throw new Error(
        "Direct upload to Backblaze B2 was blocked by CORS or network error. Enable CORS (s3_put, s3_get, s3_head) in your Backblaze B2 Bucket Settings."
      );
    }
    throw err;
  }

  if (putRes.status < 200 || putRes.status >= 300) {
    throw new Error(`Bucket upload failed (HTTP ${putRes.status}). Check Backblaze B2 CORS and key permissions.`);
  }

  setProgress(100);
  setBanner(uploadStatus, `Finalizing ${file.name} in library...`);
  const completeRes = await fetch("/api/roms/complete", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${code}`
    },
    body: JSON.stringify({
      key: presignPayload.key,
      title: titleInput.value.trim(),
      system: systemSelect.value,
      genre: genreInput.value.trim() || "Arcade"
    })
  });
  const completePayload = await completeRes.json();
  if (!completeRes.ok) {
    throw new Error(completePayload.error || "Could not save ROM metadata.");
  }
  return completePayload.game;
}

async function uploadDirectToServer(code, file) {
  setProgress(0);
  const asciiHeader = (val) => String(val || "").replace(/[^\x20-\x7E]/g, "").trim();
  const res = await uploadWithXhr(
    "/api/roms",
    "POST",
    file,
    {
      "Content-Type": "application/octet-stream",
      Authorization: `Bearer ${code}`,
      "X-Rom-Filename": asciiHeader(file.name) || "game.rom",
      "X-Rom-Title": asciiHeader(titleInput.value),
      "X-Rom-System": systemSelect.value,
      "X-Rom-Genre": asciiHeader(genreInput.value) || "Arcade"
    },
    (pct, loaded, total) => {
      setProgress(pct);
      setBanner(
        uploadStatus,
        `Uploading ${file.name} (${Math.round(pct)}% · ${formatBytes(loaded)} / ${formatBytes(total)})...`
      );
    }
  );

  let payload = {};
  try {
    payload = JSON.parse(res.responseText || "{}");
  } catch {
    payload = {};
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(payload.error || `Upload failed (HTTP ${res.status}).`);
  }
  return payload.game;
}

uploadButton.addEventListener("click", async () => {
  if (!selectedFile) {
    setBanner(uploadStatus, "Please choose a ROM file first.", "error");
    return;
  }

  if (selectedFile.size <= 0 || selectedFile.size > maxUploadBytes) {
    setBanner(
      uploadStatus,
      `ROM file must be between 1 byte and ${formatBytes(maxUploadBytes)}.`,
      "error"
    );
    return;
  }

  const code = passcodeInput.value.trim() || sessionPasscode;
  if (!code) {
    setBanner(uploadStatus, "Please enter your upload passcode.", "error");
    passcodeInput.focus();
    return;
  }

  uploadButton.disabled = true;
  setBanner(uploadStatus, `Uploading ${selectedFile.name} to storage...`);

  try {
    const game = storageType === "s3"
      ? await uploadViaPresignedS3(code, selectedFile)
      : await uploadDirectToServer(code, selectedFile);

    sessionPasscode = code;
    selectedFile = null;
    fileInput.value = "";
    titleInput.value = "";
    selectedFileLabel.textContent = "Drag and drop a ROM file or click to browse";
    setProgress(null);

    uploadStatus.className = "status-banner success";
    uploadStatus.innerHTML = "";
    const msg = document.createTextNode(`Saved "${game.title}" to storage! `);
    const playLink = document.createElement("a");
    playLink.href = `play.html?id=${encodeURIComponent(game.id)}&system=${encodeURIComponent(game.system)}`;
    playLink.className = "text-link";
    playLink.textContent = "Play Now →";
    uploadStatus.appendChild(msg);
    uploadStatus.appendChild(playLink);

    await refreshStorageList();
  } catch (err) {
    setProgress(null);
    setBanner(uploadStatus, (err && err.message) || "Network error while uploading ROM.", "error");
  } finally {
    uploadButton.disabled = false;
  }
});

initUploadPage();
