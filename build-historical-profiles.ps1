param(
  [Parameter(Mandatory = $true)]
  [string]$ArchivePath,
  [string]$OutputPath = (Join-Path $PSScriptRoot 'historical-traffic-profiles.json')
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

public static class HistoricalProfileBuilder
{
    private sealed class SiteSheet
    {
        public string Id;
        public string SheetPath;
    }

    private sealed class SampleBucket
    {
        public double SpeedSumInverse;
        public double Observations;
        public void Add(double observations, double speed)
        {
            Observations += observations;
            SpeedSumInverse += observations / speed;
        }
    }

    private sealed class ProfileValue
    {
        public double Speed;
        public int Days;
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
        var allValues = new Dictionary<string, List<double>>(StringComparer.Ordinal);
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

                                        if (isAnyVehicle)
                                        {
                                            anyVehicleInverseSpeedSum += intensity / speed;
                                            anyVehicleObservationSum += intensity;
                                        }
                                        else
                                        {
                                            averageCategoryInverseSpeedSum += intensity / speed;
                                            averageCategoryObservationSum += intensity;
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
        return "Profielbestand aangemaakt: " + outputPath + "; jaren: " + String.Join(", ", years) + "; meetpunt/tijdvak-combinaties: " + validPeriods.ToString("N0", CultureInfo.InvariantCulture) + "; geaccepteerde rijstrookregels: " + acceptedRows.ToString("N0", CultureInfo.InvariantCulture);
    }

    private static bool IsExcluded(string value)
    {
        if (String.IsNullOrWhiteSpace(value)) return false;
        var normalized = value.Trim().ToLowerInvariant();
        return normalized == "1" || normalized == "true" || normalized == "yes" || normalized == "ja" || normalized.Contains("excluded") || normalized.Contains("uitgesloten");
    }

    private static void FlushPeriod(string siteId, DateTime date, double anyVehicleObservations, double anyVehicleInverseSpeedSum, double averageCategoryObservations, double averageCategoryInverseSpeedSum, Dictionary<string, List<double>> values, ref long validPeriods, ref double validObservations)
    {
        double observations = anyVehicleObservations > 0 ? anyVehicleObservations : averageCategoryObservations;
        double inverseSpeedSum = anyVehicleObservations > 0 ? anyVehicleInverseSpeedSum : averageCategoryInverseSpeedSum;
        if (observations <= 0 || inverseSpeedSum <= 0 || date == DateTime.MinValue) return;
        double speed = observations / inverseSpeedSum;
        if (speed <= 0 || speed > 140) return;
        int slot = (date.Hour * 60 + date.Minute) / 15;
        if (slot < 0 || slot > 95) return;
        string key = siteId + "|" + ((int)date.DayOfWeek).ToString(CultureInfo.InvariantCulture) + "|" + slot.ToString(CultureInfo.InvariantCulture);
        List<double> samples;
        if (!values.TryGetValue(key, out samples)) values[key] = samples = new List<double>();
        samples.Add(speed);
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

    private static double Median(IEnumerable<double> values)
    {
        var sorted = values.OrderBy(v => v).ToArray();
        if (sorted.Length == 0) return 0;
        int middle = sorted.Length / 2;
        return sorted.Length % 2 == 0 ? (sorted[middle - 1] + sorted[middle]) / 2.0 : sorted[middle];
    }

    private static string Number(double value)
    {
        return Math.Round(value, 1).ToString("0.0", CultureInfo.InvariantCulture);
    }

    private static string MakeJson(Dictionary<string, List<double>> values, SortedSet<int> years, long periods, double observations, long rows)
    {
        var ids = values.Keys.Select(k => k.Split('|')[0]).Distinct().OrderBy(id => id, StringComparer.Ordinal).ToArray();
        var output = new StringBuilder(1024 * 1024);
        output.Append("{\"formatVersion\":1,\"generatedAt\":\"").Append(DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture)).Append("\",\"sourceYears\":[");
        output.Append(String.Join(",", years.Select(y => y.ToString(CultureInfo.InvariantCulture))));
        output.Append("],\"validPeriods\":").Append(periods.ToString(CultureInfo.InvariantCulture));
        output.Append(",\"trafficIntensityWeight\":").Append(Number(observations));
        output.Append(",\"acceptedLaneRows\":").Append(rows.ToString(CultureInfo.InvariantCulture));
        output.Append(",\"profileMethod\":\"Mediaan van geldige gemiddelde anyVehicle-snelheden per meetpunt, weekdag en kwartier; rijstroken gewogen met gemeten verkeersintensiteit.\",\"sites\":{");
        bool firstSite = true;
        foreach (var id in ids)
        {
            if (!firstSite) output.Append(',');
            firstSite = false;
            output.Append('"').Append(Escape(id)).Append("\":[");
            for (int weekday = 0; weekday < 7; weekday++)
            {
                if (weekday > 0) output.Append(',');
                var slots = new ProfileValue[96];
                for (int slot = 0; slot < 96; slot++)
                {
                    List<double> samples;
                    if (values.TryGetValue(id + "|" + weekday.ToString(CultureInfo.InvariantCulture) + "|" + slot.ToString(CultureInfo.InvariantCulture), out samples))
                        slots[slot] = new ProfileValue { Speed = Median(samples), Days = samples.Count };
                }
                var baseline = Median(Enumerable.Range(8, 12).Where(i => slots[i] != null).Select(i => slots[i].Speed));
                output.Append("{\"baselineKmh\":").Append(Number(baseline)).Append(",\"slots\":[");
                for (int slot = 0; slot < 96; slot++)
                {
                    if (slot > 0) output.Append(',');
                    var value = slots[slot];
                    if (value == null) output.Append("null");
                    else output.Append("{\"speedKmh\":").Append(Number(value.Speed)).Append(",\"sampleDays\":").Append(value.Days.ToString(CultureInfo.InvariantCulture)).Append('}');
                }
                output.Append("]}");
            }
            output.Append(']');
        }
        output.Append("}}");
        return output.ToString();
    }

    private static string Escape(string value)
    {
        return value.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }
}
'@

$resolvedArchive = (Resolve-Path -LiteralPath $ArchivePath).Path
$resolvedOutput = [System.IO.Path]::GetFullPath($OutputPath)
$result = [HistoricalProfileBuilder]::Build($resolvedArchive, $resolvedOutput)
Write-Output $result
