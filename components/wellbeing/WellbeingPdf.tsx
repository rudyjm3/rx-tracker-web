import { Document, Page, Text, View, Svg, Line, Circle, Polyline, pdf } from "@react-pdf/renderer";
import { scale, yTicks, titleFor, reportRows, colors, dateLabel, type Report } from "@/lib/wellbeing";
import { reportHtml } from "@/lib/wellbeing-print";

export function WellbeingPdf({ report }: { report: Report }) {
  const { options: o, trend: t } = report;
  const heading = { fontSize: 14, fontFamily: "Helvetica-Bold", marginTop: 12, marginBottom: 6 };
  return (
    <Document title="RxTracker report">
      <Page
        size="LETTER"
        style={{
          padding: 40,
          paddingBottom: 56,
          fontFamily: "Helvetica",
          fontSize: 10,
          color: "#102b57",
          lineHeight: 1.4,
        }}
      >
        <Text>RxTracker · Generated {new Date().toLocaleDateString()}</Text>
        <Text style={{ ...heading, fontSize: 21 }}>{titleFor(t.mode)} report</Text>
        <Text>
          {t.patient} · {report.scope}
        </Text>
        <Text>
          {dateLabel(t.start)} – {dateLabel(t.end)} · {t.rows.length} entries
        </Text>
        {o.summary &&
          t.series.map((s) => (
            <Text key={s.metric} style={{ marginTop: 6, fontFamily: "Helvetica-Bold" }}>
              {s.stat}
            </Text>
          ))}
        {o.graph && (
          <View wrap={false} style={{ marginVertical: 12 }}>
            <Text>{t.explanation}</Text>
            <Svg width={532} height={268} viewBox="0 0 364 184">
              {yTicks.map((v) => (
                <Line key={v} x1={26} x2={338} y1={14 + (10 - v) * 16} y2={14 + (10 - v) * 16} stroke="#d7e6f8" />
              ))}
              {yTicks.map((v) => (
                <Text key={v} x={4} y={17 + (10 - v) * 16} style={{ fontSize: 9 }}>
                  {String(v)}
                </Text>
              ))}
              {t.ticks.map((a) => (
                <Text key={a.x} x={a.x - 12} y={177} style={{ fontSize: 9 }}>
                  {a.label}
                </Text>
              ))}
              {o.changes &&
                !t.single &&
                t.changes.map((c, i) => (
                  <Line key={i} x1={c.x} x2={c.x} y1={6} y2={158} stroke="#8053ad" strokeDasharray="2 3" />
                ))}
              {t.series.map((s) =>
                s.points.length > 1 ? (
                  <Polyline
                    key={s.metric}
                    points={s.line}
                    fill="none"
                    stroke={colors[s.metric]}
                    strokeWidth={1.6}
                    strokeDasharray={s.metric === "mood" ? "6 4" : undefined}
                  />
                ) : null,
              )}
              {t.series.flatMap((s) =>
                s.points.map((p, i) => (
                  <Circle key={s.metric + i} cx={p.x} cy={p.y} r={2.7} fill={colors[s.metric]} />
                )),
              )}
            </Svg>
            {t.series.map((s) => (
              <Text key={s.metric} style={{ color: colors[s.metric] }}>
                {s.metric === "pain" ? "Solid" : "Dashed"} · {scale(s.metric)}
              </Text>
            ))}
          </View>
        )}
        {o.insights && t.insights && <Text>{t.insights}</Text>}
        {o.changes && t.changes.length > 0 && (
          <View>
            <Text style={heading}>Medication changes</Text>
            {t.changes.map((c, i) => (
              <Text key={i}>
                {dateLabel(c.date)} · {c.label}
              </Text>
            ))}
          </View>
        )}
        {o.history && (
          <View>
            <Text style={heading} minPresenceAhead={45}>
              Detailed history
            </Text>
            {reportRows(report).map((r, i) => (
              <View key={i} wrap={false} style={{ paddingVertical: 7, borderTop: "1 solid #d7e6f8" }}>
                <Text style={{ fontFamily: "Helvetica-Bold" }}>
                  {r.when} {r.scores}
                </Text>
                <Text>{r.label}</Text>
                {r.details && <Text style={{ color: "#384b64" }}>{r.details}</Text>}
              </View>
            ))}
          </View>
        )}
        <Text
          fixed
          style={{ position: "absolute", bottom: 24, left: 40, fontSize: 9 }}
          render={({ pageNumber, totalPages }) =>
            "RxTracker   ·   " + titleFor(t.mode) + "   ·   " + pageNumber + " / " + totalPages
          }
        />
      </Page>
    </Document>
  );
}

export async function saveReport(report: Report, action: "print" | "download" | "share") {
  if (action === "print") {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;left:-10000px;width:816px;height:1056px;border:0";
    frame.title = "Printable report";
    frame.srcdoc = reportHtml(report);
    await new Promise<void>((resolve, reject) => {
      frame.onload = () => {
        const win = frame.contentWindow;
        if (!win) {
          frame.remove();
          reject(new Error("Print unavailable"));
          return;
        }
        win.onafterprint = () => frame.remove();
        try {
          win.focus();
          win.print();
          resolve();
        } catch (err) {
          frame.remove();
          reject(err);
        }
      };
      document.body.append(frame);
    });
    return;
  }
  const file = new File(
    [await pdf(<WellbeingPdf report={report} />).toBlob()],
    "RxTracker-" + report.trend.mode + "-" + report.trend.end + ".pdf",
    { type: "application/pdf" },
  );
  if (action === "share") {
    if (!navigator.canShare?.({ files: [file] })) throw Error("Sharing unsupported");
    await navigator.share({ files: [file] });
    return;
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
