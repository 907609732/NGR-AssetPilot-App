import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const officeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRel = "http://schemas.openxmlformats.org/package/2006/relationships";
const rich = "http://schemas.microsoft.com/office/spreadsheetml/2017/richdata";
const richRel = "http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel";
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

interface CellImage {
  address: string;
  data: Uint8Array;
}

/** ExcelJS produces the worksheet and formatting. Add the native local-image
 * rich values and link them to the explicit cells in the generated package. */
export function embedCellImages(input: Uint8Array, images: CellImage[]) {
  if (!images.length) return input;
  const parts = unzipSync(input);
  const zip: Zippable = { ...parts };
  const set = (name: string, xml: string) => { zip[name] = strToU8(xml); };
  const patch = (name: string, end: string, addition: string) => {
    const xml = strFromU8(parts[name]);
    if (!xml.includes(end)) throw new Error("无法写入月报图片");
    set(name, xml.replace(end, addition + end));
  };
  const byAddress = new Map(images.map((image, i) => [image.address, i + 1]));
  const sheet = "xl/worksheets/sheet1.xml";
  let linked = 0;
  set(sheet, strFromU8(parts[sheet]).replace(/<c r="([A-Z]+\d+)"[^>]*>/g, (tag, address: string) => {
    const index = byAddress.get(address);
    if (!index) return tag;
    linked++;
    return tag.replace(/>$/, ` vm="${index}">`);
  }));
  if (linked !== images.length) throw new Error("月报图片与行未能对应");

  const richParts = [
    ["metadata.xml", `${officeRel}/sheetMetadata`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"],
    ["richData/richValueRel.xml", "http://schemas.microsoft.com/office/2022/10/relationships/richValueRel", "application/vnd.ms-excel.richvaluerel+xml"],
    ["richData/rdrichvalue.xml", "http://schemas.microsoft.com/office/2017/06/relationships/rdRichValue", "application/vnd.ms-excel.rdrichvalue+xml"],
    ["richData/rdrichvaluestructure.xml", "http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueStructure", "application/vnd.ms-excel.rdrichvaluestructure+xml"],
    ["richData/rdRichValueTypes.xml", "http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueTypes", "application/vnd.ms-excel.rdrichvaluetypes+xml"],
  ];
  // The named IDs are scoped to workbook.xml.rels and do not collide with ExcelJS's rId counters.
  patch("xl/_rels/workbook.xml.rels", "</Relationships>", richParts.map(([target, type], i) =>
    `<Relationship Id="rIdTapdImage${i + 1}" Type="${type}" Target="${target}"/>`).join(""));
  patch("[Content_Types].xml", "</Types>", '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
    richParts.map(([name, , type]) => `<Override PartName="/xl/${name}" ContentType="${type}"/>`).join(""));
  const indexed = (fn: (i: number) => string) => images.map((_, i) => fn(i)).join("");
  const count = images.length;
  set("xl/metadata.xml", header + `<metadata xmlns="${spreadsheet}" xmlns:xlrd="${rich}"><metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1"/></metadataTypes><futureMetadata name="XLRICHVALUE" count="${count}">` +
    indexed((i) => `<bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="${i}"/></ext></extLst></bk>`) +
    `</futureMetadata><valueMetadata count="${count}">` + indexed((i) => `<bk><rc t="1" v="${i}"/></bk>`) + "</valueMetadata></metadata>");
  set("xl/richData/richValueRel.xml", header + `<richValueRels xmlns="${richRel}" xmlns:r="${officeRel}">` +
    indexed((i) => `<rel r:id="rId${i + 1}"/>`) + "</richValueRels>");
  set("xl/richData/_rels/richValueRel.xml.rels", header + `<Relationships xmlns="${packageRel}">` +
    indexed((i) => `<Relationship Id="rId${i + 1}" Type="${officeRel}/image" Target="../media/image${i + 1}.jpeg"/>`) + "</Relationships>");
  set("xl/richData/rdrichvalue.xml", header + `<rvData xmlns="${rich}" count="${count}">` +
    indexed((i) => `<rv s="0"><v>${i}</v><v>5</v><v>游戏截图</v></rv>`) + "</rvData>");
  set("xl/richData/rdrichvaluestructure.xml", header + `<rvStructures xmlns="${rich}" count="1"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/><k n="Text" t="s"/></s></rvStructures>`);
  const keyFlags = ["_Self", "_DisplayString", "_Flags", "_Format", "_SubLabel", "_Attribution", "_Icon", "_Display", "_CanonicalPropertyNames", "_ClassificationId"];
  set("xl/richData/rdRichValueTypes.xml", header + `<rvTypesInfo xmlns="${rich}2" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x="${spreadsheet}" mc:Ignorable="x"><global><keyFlags>` +
    keyFlags.map((key) => `<key name="${key}">${key === "_Self" ? '<flag name="ExcludeFromFile" value="1"/>' : ""}<flag name="ExcludeFromCalcComparison" value="1"/></key>`).join("") +
    "</keyFlags></global></rvTypesInfo>");
  images.forEach(({ data }, i) => { zip[`xl/media/image${i + 1}.jpeg`] = [data, { level: 0 }]; });
  return zipSync(zip, { level: 6 });
}
