// 틀(마스터·레이아웃·테마·그림)과 슬라이드를 PowerPoint 파일 하나로 묶는다. 보고서(pptx.mjs)와 정리한 회사 양식(template.mjs)이 함께 쓴다.
// 틀은 내장 기본 틀(pptx.mjs)이거나, 회사 양식에서 쓰는 부품만 가져온 것(template.mjs parseTemplate)이다.
import { zipToBuffer } from './zip.mjs';
import { XML_HEAD, REL, relsXml, contentTypesXml, corePropsXml, appPropsXml, CORE_TYPE, APP_TYPE } from './ooxml.mjs';

export const PML_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const PML = 'application/vnd.openxmlformats-officedocument.presentationml';

/**
 * @param {object} frame 틀: { cx, cy, sizeType, notesCx, notesCy, defaultTextStyle, masters:[{id,part}], presTheme, layouts:{cover,body,closing}, parts:[{name,data}], types, imageDefaults }
 * @param {{xml:string, layout:'cover'|'body'|'closing', links?:({url:string}|{slide:number})[]}[]} slides links 는 rId2 부터 차례로
 * @param {{title:string, now?:number}} o 문서 속성의 제목(만든 프로그램 이름 외의 사용자·조직 정보는 넣지 않는다)
 */
export function packagePptx(frame, slides, { title, now = Date.now() }) {
  const f = frame;
  const slideName = (i) => `ppt/slides/slide${i + 1}.xml`;
  const parts = [];
  const overrides = { 'ppt/presentation.xml': `${PML}.presentation.main+xml` };
  slides.forEach((s, i) => {
    const layout = f.layouts[s.layout] || f.layouts.body;
    parts.push({ name: slideName(i), data: s.xml });
    overrides[slideName(i)] = `${PML}.slide+xml`;
    parts.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data: relsXml([
        { id: 'rId1', type: REL.slideLayout, target: `../../${layout}` },
        ...(s.links ?? []).map((l, n) => (l.url
          ? { id: `rId${n + 2}`, type: REL.hyperlink, target: l.url, external: true }
          : { id: `rId${n + 2}`, type: REL.slide, target: `slide${l.slide}.xml` })),
      ]),
    });
  });

  const presRels = [
    ...f.masters.map((master, i) => ({ id: `rId${i + 1}`, type: REL.slideMaster, target: master.part.replace(/^ppt\//, '') })),
    ...slides.map((_, i) => ({ id: `rId${f.masters.length + i + 1}`, type: REL.slide, target: `slides/slide${i + 1}.xml` })),
  ];
  const nextRel = () => `rId${presRels.length + 1}`;
  presRels.push({ id: nextRel(), type: REL.presProps, target: 'presProps.xml' });
  presRels.push({ id: nextRel(), type: REL.viewProps, target: 'viewProps.xml' });
  presRels.push({ id: nextRel(), type: REL.tableStyles, target: 'tableStyles.xml' });
  if (f.presTheme) presRels.push({ id: nextRel(), type: REL.theme, target: f.presTheme.replace(/^ppt\//, '') });

  const sizeType = f.sizeType ? ` type="${f.sizeType}"` : '';
  const presentation = `${XML_HEAD}<p:presentation ${PML_NS} saveSubsetFonts="1"><p:sldMasterIdLst>${f.masters.map((master, i) => `<p:sldMasterId id="${master.id}" r:id="rId${i + 1}"/>`).join('')}</p:sldMasterIdLst>`
    + `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${f.masters.length + i + 1}"/>`).join('')}</p:sldIdLst>`
    + `<p:sldSz cx="${f.cx}" cy="${f.cy}"${sizeType}/><p:notesSz cx="${f.notesCx}" cy="${f.notesCy}"/>${f.defaultTextStyle}</p:presentation>`;

  Object.assign(overrides, f.types, {
    'ppt/presProps.xml': `${PML}.presProps+xml`,
    'ppt/viewProps.xml': `${PML}.viewProps+xml`,
    'ppt/tableStyles.xml': `${PML}.tableStyles+xml`,
    'docProps/core.xml': CORE_TYPE,
    'docProps/app.xml': APP_TYPE,
  });

  const all = [
    { name: '[Content_Types].xml', data: contentTypesXml(overrides, f.imageDefaults) },
    { name: '_rels/.rels', data: relsXml([
      { id: 'rId1', type: REL.officeDocument, target: 'ppt/presentation.xml' },
      { id: 'rId2', type: REL.coreProps, target: 'docProps/core.xml' },
      { id: 'rId3', type: REL.appProps, target: 'docProps/app.xml' },
    ]) },
    { name: 'ppt/presentation.xml', data: presentation },
    { name: 'ppt/_rels/presentation.xml.rels', data: relsXml(presRels) },
    { name: 'ppt/presProps.xml', data: `${XML_HEAD}<p:presentationPr ${PML_NS}/>` },
    { name: 'ppt/viewProps.xml', data: `${XML_HEAD}<p:viewPr ${PML_NS}/>` },
    { name: 'ppt/tableStyles.xml', data: `${XML_HEAD}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>` },
    { name: 'docProps/core.xml', data: corePropsXml({ title, now }) },
    { name: 'docProps/app.xml', data: appPropsXml(`<Slides>${slides.length}</Slides>`) },
    ...f.parts,
    ...parts,
  ];
  const mtime = new Date(now);
  return zipToBuffer(all.map((p) => ({ name: p.name, data: Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data, 'utf8'), mtime })));
}
