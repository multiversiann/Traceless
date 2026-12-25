import React, { useState, useRef } from 'react';
import exifr from 'exifr';
import { PDFDocument, PDFName, PDFRef } from 'pdf-lib';

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

function formatTagValue(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toLocaleString();
  if (Array.isArray(val)) return val.join(', ');
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function getRiskBadgeStyle(risk) {
  if (risk === 'HIGH' || risk === 'HIGH RISK') {
    return 'bg-red-50 text-red-700 border-red-200';
  }
  if (risk === 'MEDIUM' || risk === 'MEDIUM RISK') {
    return 'bg-amber-50 text-amber-700 border-amber-200';
  }
  if (risk === 'CLEAN') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
  return 'bg-blue-50 text-blue-700 border-blue-200';
}

async function inspectImage(file) {
  const tags = [];
  let gps = null;

  try {
    const data = await exifr.parse(file, {
      tiff: true,
      exif: true,
      gps: true,
      xmp: true,
      iptc: true,
    });

    if (data) {
      if (typeof data.latitude === 'number' && typeof data.longitude === 'number') {
        gps = { lat: data.latitude, lng: data.longitude };
        tags.push({
          key: 'GPS Coordinates',
          value: `${data.latitude.toFixed(6)}, ${data.longitude.toFixed(6)}`,
          risk: 'HIGH',
        });
      }

      const interestingKeys = [
        ['Make', 'Device Brand', 'MEDIUM'],
        ['Model', 'Device Model', 'HIGH'],
        ['LensModel', 'Camera Lens', 'LOW'],
        ['Software', 'Software / OS', 'MEDIUM'],
        ['DateTimeOriginal', 'Date Taken', 'MEDIUM'],
        ['CreateDate', 'Created Date', 'MEDIUM'],
        ['ModifyDate', 'Modified Date', 'LOW'],
        ['Artist', 'Author / Artist', 'HIGH'],
        ['Copyright', 'Copyright', 'LOW'],
        ['HostComputer', 'Host Computer', 'HIGH'],
      ];

      const seen = new Set(['latitude', 'longitude']);

      for (const [rawKey, label, risk] of interestingKeys) {
        if (data[rawKey] !== undefined && data[rawKey] !== '') {
          tags.push({ key: label, value: formatTagValue(data[rawKey]), risk });
          seen.add(rawKey);
        }
      }

      let extraCount = 0;
      for (const [k, v] of Object.entries(data)) {
        if (seen.has(k) || extraCount >= 12) continue;
        if (v instanceof Uint8Array || ArrayBuffer.isView(v)) continue;
        const str = formatTagValue(v);
        if (str && str.length < 120) {
          tags.push({ key: k, value: str, risk: 'LOW' });
          extraCount++;
        }
      }
    }
  } catch {
    // No readable EXIF metadata
  }

  return { tags, gps };
}

async function inspectPdf(file) {
  const tags = [];
  const buffer = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buffer, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const fields = [
    ['Title', () => pdfDoc.getTitle(), 'LOW'],
    ['Author', () => pdfDoc.getAuthor(), 'HIGH'],
    ['Creator', () => pdfDoc.getCreator(), 'MEDIUM'],
    ['Producer', () => pdfDoc.getProducer(), 'MEDIUM'],
    ['Subject', () => pdfDoc.getSubject(), 'LOW'],
    ['Keywords', () => pdfDoc.getKeywords(), 'LOW'],
    ['Creation Date', () => pdfDoc.getCreationDate(), 'MEDIUM'],
    ['Modification Date', () => pdfDoc.getModificationDate(), 'MEDIUM'],
  ];

  for (const [label, readValue, risk] of fields) {
    try {
      const value = readValue();
      if (value && String(value).trim() !== '') {
        tags.push({ key: label, value: formatTagValue(value), risk });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      tags.push({
        key: label,
        value: `Could not parse PDF metadata: ${reason}`,
        risk,
      });
    }
  }
  if (pdfDoc.catalog.has(PDFName.of('Metadata'))) {
    tags.push({
      key: 'XMP Metadata',
      value: 'Embedded XMP metadata stream found',
      risk: 'HIGH',
    });
  }

  return { tags, gps: null };
}

async function scrubImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);

      const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      canvas.toBlob(
        (blob) => {
          if (!blob) return reject(new Error('Failed to generate clean image.'));
          resolve(blob);
        },
        outputType,
        0.95
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file.'));
    };

    img.src = url;
  });
}

async function scrubPdf(file) {
  const buffer = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buffer, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const metadataKey = PDFName.of('Metadata');
  const metadataRef = pdfDoc.catalog.get(metadataKey);
  pdfDoc.catalog.delete(metadataKey);
  if (metadataRef instanceof PDFRef) {
    pdfDoc.context.delete(metadataRef);
  }

  const infoRef = pdfDoc.context.trailerInfo.Info;
  if (infoRef instanceof PDFRef) {
    pdfDoc.context.delete(infoRef);
  }
  pdfDoc.context.trailerInfo.Info = undefined;

  const cleanBytes = await pdfDoc.save();
  const verifiedPdf = await PDFDocument.load(cleanBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  if (
    verifiedPdf.catalog.has(metadataKey) ||
    verifiedPdf.context.trailerInfo.Info !== undefined
  ) {
    throw new Error('Could not verify removal of PDF metadata.');
  }

  return new Blob([cleanBytes], { type: 'application/pdf' });
}

export default function App() {
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const fileInputRef = useRef(null);

  const selectedItem = items.find((i) => i.id === selectedId) || items[0] || null;

  const handleFiles = async (fileList) => {
    const validFiles = Array.from(fileList).filter(
      (f) => f.type.startsWith('image/') || f.type === 'application/pdf'
    );
    if (validFiles.length === 0) return;

    setIsProcessing(true);
    const newEntries = [];
    const failedFiles = [];

    for (const file of validFiles) {
      let previewUrl = null;
      try {
        if (file.size === 0) {
          throw new Error('File is empty (0 bytes).');
        }

        const isPdf = file.type === 'application/pdf';
        previewUrl = isPdf ? null : URL.createObjectURL(file);
        const { tags, gps } = isPdf ? await inspectPdf(file) : await inspectImage(file);

        const hasHigh = tags.some((t) => t.risk === 'HIGH');
        const riskLevel = tags.length === 0 ? 'CLEAN' : hasHigh ? 'HIGH RISK' : 'MEDIUM RISK';

        newEntries.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          name: file.name,
          type: isPdf ? 'PDF' : 'IMAGE',
          size: file.size,
          previewUrl,
          tags,
          gps,
          riskLevel,
          status: tags.length === 0 ? 'Already Clean' : 'Leaks Detected',
          cleanBlob: null,
          cleanSize: null,
          verifiedAfterTags: null,
        });
      } catch (err) {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        const reason = err instanceof Error ? err.message : String(err);
        failedFiles.push(`${file.name}: ${reason}`);
      }
    }

    if (newEntries.length > 0) {
      setItems((prev) => [...newEntries, ...prev]);
      setSelectedId(newEntries[0].id);
    }
    setIsProcessing(false);
    if (failedFiles.length > 0) {
      alert(`Could not read the following file(s):\n${failedFiles.join('\n')}`);
    }
  };

  const handleScrubOne = async (item) => {
    try {
      const cleanBlob =
        item.type === 'PDF' ? await scrubPdf(item.file) : await scrubImage(item.file);

      let remainingCount = 0;
      if (item.type === 'IMAGE') {
        const recheck = await exifr.parse(cleanBlob).catch(() => null);
        remainingCount = recheck ? Object.keys(recheck).length : 0;
      }

      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id
            ? {
                ...entry,
                status: 'Scrubbed & Verified',
                riskLevel: 'CLEAN',
                cleanBlob,
                cleanSize: cleanBlob.size,
                verifiedAfterTags: remainingCount,
              }
            : entry
        )
      );
    } catch (err) {
      alert(`Could not scrub ${item.name}: ${err.message}`);
    }
  };

  const handleScrubAll = async () => {
    for (const item of items) {
      if (!item.cleanBlob) {
        await handleScrubOne(item);
      }
    }
  };

  const downloadCleanFile = (item) => {
    if (!item.cleanBlob) return;
    const url = URL.createObjectURL(item.cleanBlob);
    const a = document.createElement('a');
    const dotIndex = item.name.lastIndexOf('.');
    const base = dotIndex !== -1 ? item.name.slice(0, dotIndex) : item.name;
    const ext = item.type === 'PDF' ? '.pdf' : item.file.type === 'image/png' ? '.png' : '.jpg';
    a.href = url;
    a.download = `${base}_clean${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const removeItem = (id) => {
    setItems((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      const next = prev.filter((i) => i.id !== id);
      if (selectedId === id) {
        setSelectedId(next[0]?.id || null);
      }
      return next;
    });
  };

  const totalTagsFound = items.reduce((sum, i) => sum + i.tags.length, 0);
  const scrubbedCount = items.filter((i) => i.cleanBlob).length;
  const gpsLeaksCount = items.filter((i) => i.gps).length;

  return (
    <div className="min-h-screen bg-white text-black flex flex-col">
      {/* HEADER (Black bar for crisp Black & White contrast) */}
      <header className="bg-black text-white px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src={`${import.meta.env.BASE_URL}IMG.png`}
              alt=""
              className="h-9 w-9 object-contain"
            />
            <div>
              <h1 className="text-lg font-bold tracking-tight">Traceless</h1>
              <p className="text-xs text-zinc-400">
                Inspect and strip hidden GPS, device, and author metadata.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-2 bg-zinc-900 border border-zinc-800 px-3.5 py-1.5 text-zinc-200">
              <span className="w-2 h-2 bg-emerald-400"></span>
              100% Free & Local — Files Never Leave Your Device
            </span>
            {items.length > 0 && (
              <button
                onClick={handleScrubAll}
                className="bg-white text-black px-4 py-1.5 font-semibold hover:bg-zinc-200 transition-colors cursor-pointer"
              >
                Scrub All ({items.length})
              </button>
            )}
          </div>
        </div>
      </header>

      {/* MAIN CONTAINER */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        {/* DROPZONE */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current?.click()}
          className={`border-2 border-dashed p-10 text-center cursor-pointer transition-all ${
            isDragging
              ? 'border-black bg-zinc-100 scale-[1.01]'
              : 'border-zinc-300 bg-zinc-50 hover:border-black hover:bg-white'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(e) => handleFiles(e.target.files)}
            className="hidden"
          />
          <div className="mx-auto w-12 h-12 bg-black text-white flex items-center justify-center text-xl font-bold mb-3">
            +
          </div>
          <p className="text-base font-bold text-black">
            {isProcessing
              ? 'Scanning hidden metadata...'
              : 'Drop photos or PDFs here, or click to browse'}
          </p>
          <p className="text-xs text-zinc-500 mt-1.5">
            Supports JPG, PNG, WebP, and PDF. Try a real photo from your phone camera to see GPS &
            device leaks.
          </p>
        </div>

        {/* SUMMARY METRICS */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="border border-zinc-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-zinc-500">Files Loaded</p>
            <p className="text-3xl font-bold mt-1 text-black">{items.length}</p>
          </div>
          <div className="border border-zinc-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-zinc-500">Hidden Tags Found</p>
            <p className="text-3xl font-bold mt-1 text-black">{totalTagsFound}</p>
          </div>
          <div className="border border-zinc-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-medium text-zinc-500">GPS Location Leaks</p>
            <p
              className={`text-3xl font-bold mt-1 ${
                gpsLeaksCount > 0 ? 'text-red-600' : 'text-black'
              }`}
            >
              {gpsLeaksCount}
            </p>
          </div>
          <div className="bg-black text-white p-5 shadow-sm">
            <p className="text-xs font-medium text-zinc-400">Files Cleaned</p>
            <p className="text-3xl font-bold mt-1">
              {scrubbedCount} <span className="text-zinc-500 text-xl">/ {items.length}</span>
            </p>
          </div>
        </div>

        {/* WORKSPACE: FILE QUEUE + METADATA INSPECTOR */}
        {items.length > 0 && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* LEFT: FILE LIST */}
            <div className="lg:col-span-4 border border-zinc-200 bg-white p-5 shadow-sm flex flex-col">
              <div className="flex items-center justify-between pb-3 border-b border-zinc-100 mb-3">
                <h2 className="text-sm font-bold">Uploaded Files</h2>
                <button
                  onClick={() => {
                    items.forEach((i) => i.previewUrl && URL.revokeObjectURL(i.previewUrl));
                    setItems([]);
                    setSelectedId(null);
                  }}
                  className="text-xs font-medium text-zinc-500 hover:text-black cursor-pointer"
                >
                  Clear All
                </button>
              </div>

              <div className="space-y-2.5">
                {items.map((item) => {
                  const isSelected = selectedItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className={`p-3.5 border cursor-pointer transition-all ${
                        isSelected
                          ? 'bg-black text-white border-black shadow-sm'
                          : 'bg-white text-black border-zinc-200 hover:border-black'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-xs truncate">{item.name}</span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 shrink-0 ${
                            isSelected ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-100 text-zinc-700'
                          }`}
                        >
                          {item.type}
                        </span>
                      </div>
                      <div className="flex items-center justify-between mt-2.5 text-[11px]">
                        <span className={isSelected ? 'text-zinc-400' : 'text-zinc-500'}>
                          {item.cleanBlob
                            ? '0 tags (Verified Clean)'
                            : `${item.tags.length} hidden tags`}
                        </span>
                        <span
                          className={`px-2 py-0.5 text-[10px] font-semibold border ${
                            isSelected
                              ? item.riskLevel === 'CLEAN'
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                                : item.riskLevel === 'HIGH RISK'
                                ? 'bg-red-500/20 text-red-300 border-red-500/30'
                                : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                              : getRiskBadgeStyle(item.riskLevel)
                          }`}
                        >
                          {item.riskLevel}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* RIGHT: LIVE METADATA INSPECTOR */}
            <div className="lg:col-span-8 border border-zinc-200 bg-white p-6 shadow-sm">
              {selectedItem && (
                <div className="space-y-5">
                  {/* FILE HEADER & ACTIONS */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-zinc-100">
                    <div className="flex items-center gap-4">
                      {selectedItem.previewUrl ? (
                        <img
                          src={selectedItem.previewUrl}
                          alt={selectedItem.name}
                          className="w-16 h-16 object-cover border border-zinc-200 shrink-0"
                        />
                      ) : (
                        <div className="w-16 h-16 bg-black text-white flex items-center justify-center text-xs font-bold shrink-0">
                          PDF
                        </div>
                      )}
                      <div>
                        <h3 className="text-base font-bold break-all">{selectedItem.name}</h3>
                        <p className="text-xs text-zinc-500 mt-0.5">
                          Original: {formatBytes(selectedItem.size)}
                          {selectedItem.cleanSize &&
                            ` → Clean: ${formatBytes(selectedItem.cleanSize)}`}
                        </p>
                        <div className="mt-1.5">
                          <span
                            className={`inline-block px-2.5 py-0.5 text-[11px] font-semibold border ${getRiskBadgeStyle(
                              selectedItem.riskLevel
                            )}`}
                          >
                            {selectedItem.status}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {!selectedItem.cleanBlob ? (
                        <button
                          onClick={() => handleScrubOne(selectedItem)}
                          className="bg-black text-white px-5 py-2.5 text-xs font-semibold hover:bg-zinc-800 transition-colors cursor-pointer"
                        >
                          Strip Supported Metadata
                        </button>
                      ) : (
                        <button
                          onClick={() => downloadCleanFile(selectedItem)}
                          className="bg-emerald-600 text-white px-5 py-2.5 text-xs font-semibold hover:bg-emerald-700 transition-colors cursor-pointer"
                        >
                          Download Clean File
                        </button>
                      )}
                      <button
                        onClick={() => removeItem(selectedItem.id)}
                        className="border border-zinc-300 text-zinc-600 px-4 py-2.5 text-xs font-medium hover:border-black hover:text-black transition-colors cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                  </div>

                  {/* BEFORE VS AFTER PROOF */}
                  {selectedItem.cleanBlob && (
                    <div className="border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
                      <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">
                        Verification Complete
                      </p>
                      <p className="text-sm mt-1">
                        Before: <strong>{selectedItem.tags.length} hidden metadata tags</strong> →
                        After: <strong>{selectedItem.verifiedAfterTags ?? 0} tags remaining</strong>
                        . Supported metadata was removed and verified. Review file contents before
                        sharing.
                      </p>
                    </div>
                  )}

                  {/* GPS LOCATION WARNING */}
                  {selectedItem.gps && !selectedItem.cleanBlob && (
                    <div className="border border-red-200 bg-red-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-red-700">
                          Exact Location Leak Found
                        </p>
                        <p className="text-xs text-red-900 mt-1">
                          This photo embeds exact GPS coordinates (
                          {selectedItem.gps.lat.toFixed(5)}, {selectedItem.gps.lng.toFixed(5)}).
                        </p>
                      </div>
                      <a
                        href={`https://www.openstreetmap.org/?mlat=${selectedItem.gps.lat}&mlon=${selectedItem.gps.lng}#map=15/${selectedItem.gps.lat}/${selectedItem.gps.lng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bg-red-600 text-white px-4 py-2 text-xs font-semibold hover:bg-red-700 transition-colors shrink-0 text-center"
                      >
                        View on Map
                      </a>
                    </div>
                  )}

                  {/* METADATA LIST */}
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wide text-zinc-500 mb-3">
                      {selectedItem.cleanBlob
                        ? 'Supported Metadata Removed From This File'
                        : 'Discovered Hidden Metadata'}
                    </h4>

                    {selectedItem.tags.length === 0 ? (
                      <div className="border border-zinc-200 bg-zinc-50 p-6 text-center text-xs text-zinc-500">
                        No EXIF, GPS, or author metadata found in this file.
                      </div>
                    ) : (
                      <div className="border border-zinc-200 divide-y divide-zinc-100 overflow-hidden">
                        {selectedItem.tags.map((tag, idx) => (
                          <div
                            key={`${tag.key}-${idx}`}
                            className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs bg-white hover:bg-zinc-50 transition-colors"
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`px-2 py-0.5 text-[10px] font-semibold border ${getRiskBadgeStyle(
                                  tag.risk
                                )}`}
                              >
                                {tag.risk}
                              </span>
                              <span className="font-semibold text-black">{tag.key}</span>
                            </div>
                            <span
                              className={`font-mono break-all ${
                                selectedItem.cleanBlob
                                  ? 'line-through text-zinc-400'
                                  : 'text-zinc-700'
                              }`}
                            >
                              {tag.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
      <footer className="border-t border-zinc-200 px-6 py-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
          <p className="text-zinc-500">
            Traceless is 100% free. Your files stay on your device.
          </p>
        </div>
      </footer>
    </div>
  );
}