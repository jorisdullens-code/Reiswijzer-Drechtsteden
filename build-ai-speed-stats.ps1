# Maakt ai-speed-stats.json voor de AI-assistent (ask-ai.js): per meetpunt, jaar, weekdag en uur de gemiddelde
# snelheid en het aandeel kwartieren onder 50 km/u (file). Zelfde bron en filters als build-historical-profiles.ps1,
# maar per kwartier het gewone gemiddelde over de rijstroken (niet gewogen), zoals het Power BI-dashboard.
# Gebruik: powershell -File build-ai-speed-stats.ps1 -ArchivePath "<map>OneDrive_...zip"
param(
  [Parameter(Mandatory = $true)]
  [string]$ArchivePath,
  [string]$OutputPath = ''
)

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Xml;
using System.Xml.Linq;

public static class SpeedStatsBuilder
{
    private sealed class SiteSheet
    {
        public string Id;
        public string SheetPath;
    }

    private static readonly XmlReaderSettings XmlSettings = new XmlReaderSettings
    {
        DtdProcessing = DtdProcessing.Prohibit,
        IgnoreComments = true,
        IgnoreWhitespace = true,
        CheckCharacters = false,
        CloseInput = true
    };

    public static string Build(string archivePath, string outputPath)
    {
        var allValues = new Dictionary<string, double[]>(StringComparer.Ordinal);
        var years = new SortedSet<int>();
        long validPeriods = 0;
        double validObservations = 0;
        long acceptedRows = 0;

        using (var file = File.OpenRead(archivePath))
        using (var archive = new ZipArchive(file, ZipArchiveMode.Read, false))
        {
            foreach (var workbookEntry in archive.Entries.OrderBy(e => e.Name, StringComparer.Ordinal))
            {
                var yearMatch = System.Text.RegularExpressions.Regex.Match(workbookEntry.Name, "(20\\d{2})");
                if (!yearMatch.Success) continue;
                int year = Int32.Parse(yearMatch.Groups[1].Value, CultureInfo.InvariantCulture);
                years.Add(year);

                using (var workbookBytes = new MemoryStream())
                using (var source = workbookEntry.Open())
                {
                    source.CopyTo(workbookBytes);
                    workbookBytes.Position = 0;
                    using (var workbook = new ZipArchive(workbookBytes, ZipArchiveMode.Read, true))
                    {
                        var sharedStrings = ReadSharedStrings(workbook.GetEntry("xl/sharedStrings.xml"));
                        var sheets = ReadWorkbookSheets(workbook);
                        var mappedSheets = ReadSiteSheets(workbook, sharedStrings, sheets);

                        foreach (var site in mappedSheets)
                        {
                            var entry = workbook.GetEntry(site.SheetPath);
                            if (entry == null) continue;
                            var currentPeriod = "";
                            DateTime currentDate = DateTime.MinValue;
                            double anyVehicleInverseSpeedSum = 0;
                            double anyVehicleObservationSum = 0;
                            double averageCategoryInverseSpeedSum = 0;
                            double averageCategoryObservationSum = 0;

                            using (var stream = entry.Open())
                            using (var reader = XmlReader.Create(stream, XmlSettings))
                            {
                                while (reader.Read())
                                {
                                    if (reader.NodeType != XmlNodeType.Element || reader.LocalName != "row") continue;
                                    using (var row = reader.ReadSubtree())
                                    {
                                        string dateRaw = "", intensityRaw = "", errorRaw = "", speedRaw = "", vehicle = "", technicalRaw = "", deviationRaw = "";
                                        ReadDataRow(row, sharedStrings, ref dateRaw, ref intensityRaw, ref errorRaw, ref speedRaw, ref vehicle, ref technicalRaw, ref deviationRaw);
                                        bool isAnyVehicle = String.Equals(vehicle, "anyVehicle", StringComparison.OrdinalIgnoreCase);
                                        bool isAverageCategory = String.Equals(vehicle, "avg_vehicle_categories", StringComparison.OrdinalIgnoreCase);
                                        if (!isAnyVehicle && !isAverageCategory) continue;

                                        DateTime date;
                                        if (!DateTime.TryParse(dateRaw, CultureInfo.InvariantCulture, DateTimeStyles.None, out date)) continue;
                                        var period = date.ToString("yyyyMMddHHmm", CultureInfo.InvariantCulture);
                                        if (currentPeriod.Length > 0 && currentPeriod != period)
                                        {
                                            FlushPeriod(site.Id, currentDate, anyVehicleObservationSum, anyVehicleInverseSpeedSum, averageCategoryObservationSum, averageCategoryInverseSpeedSum, allValues, ref validPeriods, ref validObservations);
                                            anyVehicleObservationSum = 0;
                                            anyVehicleInverseSpeedSum = 0;
                                            averageCategoryObservationSum = 0;
                                            averageCategoryInverseSpeedSum = 0;
                                        }
                                        currentPeriod = period;
                                        currentDate = date;

                                        double speed;
                                        int speedError;
                                        if (!Double.TryParse(speedRaw, NumberStyles.Float, CultureInfo.InvariantCulture, out speed) || speed <= 0 || speed > 140) continue;
                                        if (Int32.TryParse(errorRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out speedError) && speedError != 0) continue;
                                        if (IsExcluded(technicalRaw) || IsExcluded(deviationRaw)) continue;
                                        double intensity;
                                        if (!Double.TryParse(intensityRaw, NumberStyles.Float, CultureInfo.InvariantCulture, out intensity) || intensity <= 0) intensity = 1;

                                        // Gewoon gemiddelde over de rijstroken: Observation = som van de snelheden, InverseSpeed = aantal rijstroken,
                                        // zodat FlushPeriod (Observations / InverseSpeedSum) het gemiddelde geeft.
                                        if (isAnyVehicle)
                                        {
                                            anyVehicleInverseSpeedSum += 1;
                                            anyVehicleObservationSum += speed;
                                        }
                                        else
                                        {
                                            averageCategoryInverseSpeedSum += 1;
                                            averageCategoryObservationSum += speed;
                                        }
                                        acceptedRows++;
                                    }
                                }
                            }
                            FlushPeriod(site.Id, currentDate, anyVehicleObservationSum, anyVehicleInverseSpeedSum, averageCategoryObservationSum, averageCategoryInverseSpeedSum, allValues, ref validPeriods, ref validObservations);
                        }
                    }
                }
                Console.WriteLine("Ingelezen: " + year.ToString(CultureInfo.InvariantCulture) + "; geldige kwartiermetingen tot nu toe: " + validPeriods.ToString("N0", CultureInfo.InvariantCulture));
            }
        }

        var json = MakeJson(allValues, years, validPeriods, validObservations, acceptedRows);
        File.WriteAllText(outputPath, json, new UTF8Encoding(false));
        return "Snelheidsstatistiek aangemaakt: " + outputPath + "; jaren: " + String.Join(", ", years) + "; meetpunt/tijdvak-combinaties: " + validPeriods.ToString("N0", CultureInfo.InvariantCulture) + "; geaccepteerde rijstrookregels: " + acceptedRows.ToString("N0", CultureInfo.InvariantCulture);
    }

    private static bool IsExcluded(string value)
    {
        if (String.IsNullOrWhiteSpace(value)) return false;
        var normalized = value.Trim().ToLowerInvariant();
        return normalized == "1" || normalized == "true" || normalized == "yes" || normalized == "ja" || normalized.Contains("excluded") || normalized.Contains("uitgesloten");
    }

    private static void FlushPeriod(string siteId, DateTime date, double anyVehicleObservations, double anyVehicleInverseSpeedSum, double averageCategoryObservations, double averageCategoryInverseSpeedSum, Dictionary<string, double[]> values, ref long validPeriods, ref double validObservations)
    {
        double observations = anyVehicleObservations > 0 ? anyVehicleObservations : averageCategoryObservations;
        double inverseSpeedSum = anyVehicleObservations > 0 ? anyVehicleInverseSpeedSum : averageCategoryInverseSpeedSum;
        if (observations <= 0 || inverseSpeedSum <= 0 || date == DateTime.MinValue) return;
        double speed = observations / inverseSpeedSum;
        if (speed <= 0 || speed > 140) return;
        string key = siteId + "|" + date.Year.ToString(CultureInfo.InvariantCulture) + "|" + ((int)date.DayOfWeek).ToString(CultureInfo.InvariantCulture) + "|" + date.Hour.ToString(CultureInfo.InvariantCulture);
        double[] bucket;
        if (!values.TryGetValue(key, out bucket)) values[key] = bucket = new double[3];
        bucket[0] += speed;
        bucket[1] += 1;
        if (speed < 50) bucket[2] += 1;
        validPeriods++;
        validObservations += observations;
    }

    private static List<string> ReadSharedStrings(ZipArchiveEntry entry)
    {
        var result = new List<string>();
        if (entry == null) return result;
        using (var stream = entry.Open())
        using (var reader = XmlReader.Create(stream, XmlSettings))
        {
            while (reader.Read())
            {
                if (reader.NodeType != XmlNodeType.Element || reader.LocalName != "si") continue;
                using (var item = reader.ReadSubtree())
                {
                    var text = new StringBuilder();
                    while (item.Read())
                    {
                        if (item.NodeType == XmlNodeType.Element && item.LocalName == "t") text.Append(item.ReadElementContentAsString());
                    }
                    result.Add(text.ToString());
                }
            }
        }
        return result;
    }

    private static string Decode(string raw, string type, List<string> sharedStrings)
    {
        if (type != "s" || String.IsNullOrEmpty(raw)) return raw;
        int index;
        return Int32.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out index) && index >= 0 && index < sharedStrings.Count ? sharedStrings[index] : "";
    }

    private static Dictionary<string, string> ReadWorkbookSheets(ZipArchive workbook)
    {
        var workbookEntry = workbook.GetEntry("xl/workbook.xml");
        var relsEntry = workbook.GetEntry("xl/_rels/workbook.xml.rels");
        var relationships = new Dictionary<string, string>(StringComparer.Ordinal);
        using (var stream = relsEntry.Open())
        {
            var rels = XDocument.Load(stream);
            foreach (var item in rels.Descendants().Where(e => e.Name.LocalName == "Relationship"))
                relationships[(string)item.Attribute("Id")] = (string)item.Attribute("Target");
        }
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        using (var stream = workbookEntry.Open())
        {
            var doc = XDocument.Load(stream);
            foreach (var sheet in doc.Descendants().Where(e => e.Name.LocalName == "sheet"))
            {
                var name = (string)sheet.Attribute("name");
                var relation = (string)sheet.Attributes().FirstOrDefault(a => a.Name.LocalName == "id");
                string target;
                if (name == null || relation == null || !relationships.TryGetValue(relation, out target)) continue;
                result[name] = target.StartsWith("/", StringComparison.Ordinal) ? target.Substring(1) : "xl/" + target;
            }
        }
        return result;
    }

    private static List<SiteSheet> ReadSiteSheets(ZipArchive workbook, List<string> strings, Dictionary<string, string> sheets)
    {
        string mappingPath;
        if (!sheets.TryGetValue("Tabblad_mapping", out mappingPath)) throw new InvalidDataException("Het tabblad Tabblad_mapping ontbreekt.");
        var entry = workbook.GetEntry(mappingPath);
        var result = new List<SiteSheet>();
        using (var stream = entry.Open())
        using (var reader = XmlReader.Create(stream, XmlSettings))
        {
            bool first = true;
            while (reader.Read())
            {
                if (reader.NodeType != XmlNodeType.Element || reader.LocalName != "row") continue;
                using (var row = reader.ReadSubtree())
                {
                    var cells = ReadSmallRow(row, strings);
                    if (first) { first = false; continue; }
                    string sheetName, id, path;
                    if (cells.TryGetValue(1, out sheetName) && cells.TryGetValue(2, out id) && sheets.TryGetValue(sheetName, out path))
                        result.Add(new SiteSheet { Id = id, SheetPath = path });
                }
            }
        }
        return result;
    }

    private static Dictionary<int, string> ReadSmallRow(XmlReader row, List<string> strings)
    {
        var values = new Dictionary<int, string>();
        while (row.Read())
        {
            if (row.NodeType != XmlNodeType.Element || row.LocalName != "c") continue;
            int column = ColumnNumber(row.GetAttribute("r"));
            string type = row.GetAttribute("t");
            string raw = ReadCellValue(row);
            values[column] = Decode(raw, type, strings);
        }
        return values;
    }

    private static void ReadDataRow(XmlReader row, List<string> strings, ref string date, ref string intensity, ref string error, ref string speed, ref string vehicle, ref string technical, ref string deviation)
    {
        while (!row.EOF)
        {
            if (row.NodeType == XmlNodeType.Element && row.LocalName == "c")
            {
                int column = ColumnNumber(row.GetAttribute("r"));
                bool relevant = column == 3 || column == 9 || column == 11 || column == 12 || column == 15 || column == 16 || column == 17;
                if (!relevant) { row.Skip(); continue; }
                string type = row.GetAttribute("t");
                string raw = ReadCellValue(row);
                string value = Decode(raw, type, strings);
                if (column == 3) date = value;
                else if (column == 9) error = value;
                else if (column == 11) intensity = value;
                else if (column == 12) speed = value;
                else if (column == 15) vehicle = value;
                else if (column == 16) technical = value;
                else if (column == 17) deviation = value;
                continue;
            }
            if (!row.Read()) break;
        }
    }

    private static string ReadCellValue(XmlReader row)
    {
        string value = "";
        while (row.Read())
        {
            if (row.NodeType == XmlNodeType.Element && (row.LocalName == "v" || row.LocalName == "t"))
            {
                value = row.ReadElementContentAsString();
                if (row.LocalName == "v") break;
            }
            if (row.NodeType == XmlNodeType.EndElement && row.LocalName == "c") break;
        }
        return value;
    }

    private static int ColumnNumber(string cellReference)
    {
        if (String.IsNullOrEmpty(cellReference)) return 0;
        int number = 0;
        for (int i = 0; i < cellReference.Length && Char.IsLetter(cellReference[i]); i++) number = number * 26 + (Char.ToUpperInvariant(cellReference[i]) - 'A' + 1);
        return number;
    }

    private static string Number(double value)
    {
        return Math.Round(value, 1).ToString("0.0", CultureInfo.InvariantCulture);
    }

    private static string MakeJson(Dictionary<string, double[]> values, SortedSet<int> years, long periods, double observations, long rows)
    {
        // sites[id][jaar] = 168 waarden (weekdag 0 = zondag, * 24 + uur): [gemiddelde snelheid, kwartieren, kwartieren onder 50 km/u] of null
        var output = new StringBuilder(1024 * 1024);
        output.Append("{\"formatVersion\":1,\"generatedAt\":\"").Append(DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture)).Append("\",\"sourceYears\":[");
        output.Append(String.Join(",", years.Select(y => y.ToString(CultureInfo.InvariantCulture))));
        output.Append("],\"validQuarters\":").Append(periods.ToString(CultureInfo.InvariantCulture));
        output.Append(",\"method\":\"Per kwartier het gewone gemiddelde van de anyVehicle-snelheden van de rijstroken (zoals het Power BI-dashboard); per meetpunt, jaar, weekdag (0 = zondag) en uur: [gemiddelde snelheid, aantal kwartieren, aantal kwartieren onder 50 km/u].\",\"sites\":{");
        var ids = values.Keys.Select(k => k.Split('|')[0]).Distinct().OrderBy(id => id, StringComparer.Ordinal).ToArray();
        bool firstSite = true;
        foreach (var id in ids)
        {
            if (!firstSite) output.Append(',');
            firstSite = false;
            output.Append('"').Append(Escape(id)).Append("\":{");
            bool firstYear = true;
            foreach (var year in years)
            {
                if (!firstYear) output.Append(',');
                firstYear = false;
                output.Append('"').Append(year.ToString(CultureInfo.InvariantCulture)).Append("\":[");
                for (int i = 0; i < 168; i++)
                {
                    if (i > 0) output.Append(',');
                    double[] b;
                    if (!values.TryGetValue(id + "|" + year.ToString(CultureInfo.InvariantCulture) + "|" + (i / 24).ToString(CultureInfo.InvariantCulture) + "|" + (i % 24).ToString(CultureInfo.InvariantCulture), out b) || b[1] == 0) { output.Append("null"); continue; }
                    output.Append('[').Append(Number(b[0] / b[1])).Append(',').Append(b[1].ToString(CultureInfo.InvariantCulture)).Append(',').Append(b[2].ToString(CultureInfo.InvariantCulture)).Append(']');
                }
                output.Append(']');
            }
            output.Append('}');
        }
        output.Append("}}");
        return output.ToString();
    }

    private static string Escape(string value)
    {
        return value.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }
}
'@ -ReferencedAssemblies System.Xml, System.Xml.Linq, System.IO.Compression, System.IO.Compression.FileSystem

if (-not $OutputPath) { $OutputPath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'ai-speed-stats.json' }
$resolvedArchive = (Resolve-Path -LiteralPath $ArchivePath).Path
$resolvedOutput = [System.IO.Path]::GetFullPath($OutputPath)
$result = [SpeedStatsBuilder]::Build($resolvedArchive, $resolvedOutput)
Write-Output $result
