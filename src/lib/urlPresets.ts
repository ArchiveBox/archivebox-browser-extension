import { t } from './i18n';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { discourse, forums, google, lemmy, mastodon, nsfw, pixelfed, stackExchange, webmail } from './urlPresetDomains';

export function isHostHash(entry: string) {
  return /^[a-f0-9]{64}$/i.test(entry);
}

export function hashHostname(host: string) {
  return bytesToHex(sha256(utf8ToBytes(host)));
}

// Match the browser's normalized hostname separately from the route. A link in
// a query string must never turn a different site into an allowed page.
function sites(domains: string | string[], route?: RegExp, subdomains = false) {
  const entries = typeof domains === 'string' ? domains.trim().split(/\s+/) : domains;
  const hosts = new Set(entries.map(entry => entry.toLowerCase()));
  return { hosts, hasHashes: entries.some(isHostHash), route, subdomains };
}
function domains(names: string | string[], route?: RegExp) {
  return sites(names, route, true);
}

// Google publishes regional base domains, not separate directories for
// each product. Normalize only a listed base, never arbitrary lookalikes.
const googleDomains = new Set(google);
const googleService = (name: string) => name + '.google.com';
// Credentials and checkout steps occur on arbitrary sites. Check URL
// components, including fragment-based routes, without inspecting page content.
function anywhere(route: RegExp) {
  return sites([], route);
}

const reddit = 'reddit.com redd.it';
const twitter = 'twitter.com x.com';
const facebook = 'facebook.com fb.com';
const instagram = 'instagram.com';
const forumTopic = /^\/(?:t\/(?:[^/?#]+\/)?\d+|(?:threads?|topics?|posts?|discussions?)\/[^/?#]+|(?:showthread|viewtopic)\.php\?|index\.php\?(?:threads\/|topic=)|.+-t\d+\.html)/i;

// Keys persist independently of translations and the bundled domain snapshots.
// Only opt-in selections go into storage, keeping thousands of hosts out of
// every settings read, the regex editor, and messages to the service worker.
export const urlPresets = {
  wikipedia: { title: 'Wikipedia', rules: [domains('wikipedia.org')] },
  github: { title: 'GitHub', rules: [sites('github.com')] },
  hackerNews: { title: 'Hacker News', rules: [sites('news.ycombinator.com')] },
  archive: { title: 'Internet Archive', rules: [sites('archive.org')] },
  social: {
    title: 'Social media posts',
    rules: [
      domains(twitter, /^\/(?:i\/web\/|[\w]+\/)status(?:es)?\/\d+(?:[/?#]|$)/),
      domains(instagram, /^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/[\w-]+(?:[/?#]|$)/),
      domains(facebook, /^\/(?:[^/?#]+\/(?:posts|videos|photos)\/|groups\/[^/?#]+\/(?:posts|permalink)\/|(?:permalink|story|photo)\.php\?|(?:photo|watch)\/?\?|reel\/\d+)/),
      domains('tiktok.com', /^\/(?:@[^/]+\/(?:video|photo)\/\d+|v\/\d+|t\/[\w-]+)/),
      domains('threads.net threads.com', /^\/@[^/]+\/post\/[\w-]+/),
      domains('bsky.app', /^\/profile\/[^/]+\/post\/[\w-]+/),
      domains('linkedin.com', /^\/(?:posts\/|feed\/update\/|pulse\/)/),
      domains(reddit, /^\/(?:r\/[^/]+\/|user\/[^/]+\/)?comments\/[a-z0-9]+/i),
      domains('tumblr.com', /^\/(?:post\/\d+|[\w-]+\/\d{5,})/),
      domains('t.me telegram.me', /^\/(?:s\/)?[\w]+\/\d+/),
      domains('vk.com vk.ru', /^\/(?:wall-?\d+_|video-?\d+_|clip-?\d+_)/),
      domains('weibo.com weibo.cn', /^\/(?:\d+\/[a-zA-Z0-9]+|detail\/\d+|status\/\w+)/),
      domains('xiaohongshu.com', /^\/(?:explore|discovery\/item)\/[a-z0-9]+/),
      domains('douyin.com kuaishou.com', /^\/(?:video|short-video)\//),
      domains('note.com', /^\/[^/]+\/n\/n\w+/),
      domains('truthsocial.com', /^\/@[^/]+\/posts\/\d+/),
      domains('gab.com', /^\/[^/]+\/posts\/\d+/),
      domains('flickr.com', /^\/photos\/[^/]+\/\d+/),
      domains('pinterest.com pinterest.ca pinterest.co.uk pinterest.com.au pinterest.nz pinterest.de pinterest.fr pinterest.es pinterest.it pinterest.pt pinterest.at pinterest.ch pinterest.se pinterest.dk pinterest.jp pinterest.co.kr pinterest.com.mx pinterest.cl pinterest.com.br pinterest.ph pinterest.co.in pinterest.ie pinterest.ru pinterest.co.nz pinterest.nl pinterest.be', /^\/pin\/[^/?#]+/),
      domains('youtube.com', /^\/post\/[\w-]+/),
      sites(mastodon, /^\/(?:@[^/?#]+\/\d+|users\/[^/]+\/statuses\/\d+|web\/statuses\/\d+)(?:[/?#]|$)/),
      sites(pixelfed, /^\/p\/[^/]+\/\d+/),
      sites('misskey.io misskey.design misskey.art misskey.cloud misskey.systems mi.204.jp', /^\/notes\/[a-zA-Z0-9]+/),
    ],
  },
  forums: {
    title: 'Forums & Q&A',
    rules: [
      sites('news.ycombinator.com', /^\/item\?id=\d+/),
      domains(reddit, /^\/(?:r\/[^/]+\/|user\/[^/]+\/)?comments\/[a-z0-9]+/i),
      sites('redd.it', /^\/[a-z0-9]+\/?(?:[?#]|$)/),
      sites(stackExchange, /^\/(?:questions|q|a|answers)\/\d+/),
      sites(discourse, /^\/t\/(?:[^/?#]+\/)?\d+(?:[/?#]|$)/),
      sites(lemmy, /^\/(?:post|comment)\/\d+/),
      sites(forums, forumTopic),
      sites('meta.discourse.org forum.openwrt.org discourse.mozilla.org discuss.python.org forums.swift.org users.rust-lang.org internals.rust-lang.org forum.vuejs.org discuss.elastic.co discourse.julialang.org community.openai.com discuss.huggingface.co forums.macrumors.com forums.anandtech.com forums.tomshardware.com forums.developer.nvidia.com forums.archlinux.org ubuntuforums.org forum.xda-developers.com xdaforums.com www.neogaf.com www.resetera.com www.avsforum.com', forumTopic),
      domains('sitepoint.com developer.sailpoint.com tecnoblog.net tarnkappe.info developer.squareup.com testiny.io soaps.sheknows.com vaadin.com pingkai.cn', /^\/(?:community|discuss|comunidade|forums?|message-boards|tidbcommunity\/forum)\/t\//),
      domains('github.com', /^\/[^/]+\/[^/]+\/discussions\/\d+/),
      domains('quora.com', /^\/(?:[^/?#]+-){2,}[^/?#]+/),
      domains('zhihu.com', /^\/question\/\d+/),
      domains('lobste.rs', /^\/s\/[\w]+/),
      domains('v2ex.com', /^\/t\/\d+/),
      domains('tieba.baidu.com', /^\/p\/\d+/),
      domains('steamcommunity.com', /^\/(?:app\/\d+\/)?discussions\/\d+\/\d+/),
      domains('4chan.org 4channel.org', /^\/\w+\/thread\/\d+/),
      sites('news.ycombinator.com', /^\/threads\?id=/),
      domains('groups.google.com', /^\/g\/[^/]+\/c\//),
      domains('discussions.apple.com', /^\/thread\/\d+/),
      domains('forums.whirlpool.net.au', /^\/thread\//),
      domains('forums.somethingawful.com', /^\/showthread\.php\?/),
    ],
  },
  research: {
    title: 'Research & papers',
    rules: [
      sites(googleService('scholar')),
      // Publisher and repository hosts cross-checked against OpenAlex Sources
      // (https://api.openalex.org/sources, by works_count and cited_by_count).
      domains(`arxiv.org arxiv-vanity.com ar5iv.labs.arxiv.org biorxiv.org medrxiv.org chemrxiv.org psyarxiv.com
        socarxiv.org engrxiv.org eartharxiv.org preprints.org researchsquare.com ssrn.com repec.org nber.org
        semanticscholar.org openalex.org crossref.org doi.org openreview.net researchgate.net academia.edu
        scispace.com connectedpapers.com scinapse.io scite.ai paperswithcode.com dblp.org openaire.eu core.ac.uk
        unpaywall.org pubmed.ncbi.nlm.nih.gov pmc.ncbi.nlm.nih.gov ncbi.nlm.nih.gov europepmc.org clinicaltrials.gov
        cochranelibrary.com jstor.org projecteuclid.org muse.jhu.edu eric.ed.gov doaj.org philpapers.org
        sciencedirect.com springer.com springerlink.com nature.com science.org sciencemag.org cell.com
        frontiersin.org mdpi.com journals.plos.org plosone.org biomedcentral.com onlinelibrary.wiley.com
        tandfonline.com journals.sagepub.com academic.oup.com oxfordjournals.org cambridge.org journals.lww.com
        ieeexplore.ieee.org dl.acm.org aclanthology.org jmlr.org proceedings.mlr.press neurips.cc openaccess.thecvf.com
        usenix.org computer.org acs.org pubs.rsc.org iopscience.iop.org journals.aps.org aip.org spie.org
        opg.optica.org mathscinet.ams.org ams.org zbmath.org aanda.org inspirehep.net cds.cern.ch adsabs.harvard.edu
        agupubs.onlinelibrary.wiley.com pnas.org royalsocietypublishing.org annualreviews.org jamanetwork.com
        nejm.org thelancet.com bmj.com jci.org jneurosci.org ahajournals.org asm.org atsjournals.org
        elifesciences.org journals.biologists.com genetics.org embopress.org jcb.org jem.org neurology.org
        diabetesjournals.org aappublications.org cancerres.aacrjournals.org physiology.org biochemj.org
        scielo.org scielo.br redalyc.org cairn.info persee.fr openedition.org dialnet.unirioja.es theses.fr
        jstage.jst.go.jp cir.nii.ac.jp cnki.net wanfangdata.com.cn koreascience.or.kr hal.science
        zenodo.org figshare.com osf.io dataverse.harvard.edu dryad.org datadryad.org pangaea.de
        gbif.org wwpdb.org rcsb.org uniprot.org ebi.ac.uk biodiversitylibrary.org icpsr.umich.edu
        escholarship.org dspace.mit.edu dash.harvard.edu eprints.soton.ac.uk repository.cam.ac.uk
        discovery.ucl.ac.uk ora.ox.ac.uk edoc.unibas.ch digital.csic.es orbi.uliege.be eprints.whiterose.ac.uk
        opus.lib.uts.edu.au research.wur.nl osti.gov ntrs.nasa.gov cordis.europa.eu
        aeaweb.org econpapers.repec.org openknowledge.worldbank.org oecd-ilibrary.org`),
    ],
  },
  login: {
    title: 'Login & logout',
    rules: [
      anywhere(/(?:^|[\/?#&=._-])(?:log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?out|logon|logoff|sso|oauth2?|saml2?|authorize|authentication|auth|mfa|2fa)(?:[\/?#&=._-]|$)/i),
      anywhere(/[?#&](?:access_token|refresh_token|id_token|auth_token|api[_-]?key|token|sessionid|signature|x-amz-signature|x-goog-signature|samlresponse|client_secret)=/i),
    ],
  },
  passwords: {
    title: 'Passwords & signups',
    rules: [anywhere(/password|passwort|passwd|sign[-_]?up|(?:^|[\/?#&=._-])(?:register|registration|reset[-_]?pass|recover[-_]?account|verify[-_]?email|magic[-_]?link|otp)(?:[\/?#&=._-]|$)/i)],
  },
  gmail: {
    title: 'Gmail',
    rules: [sites(googleService('mail')), domains('gmail.com googlemail.com mail.googlemail.com')],
  },
  checkout: {
    title: 'Checkout & orders',
    rules: [anywhere(/(?:^|[\/?#&=._-])(?:check[-_]?out|cart|basket|order[-_]?(?:history|confirmation|details)|my[-_]?orders|orders|payment|billing|invoices?|receipts?|wallet|purchase[-_]?history)(?:[\/?#&=._-]|$)/i)],
  },
  messages: {
    title: 'Direct messages',
    rules: [
      domains('messenger.com web.whatsapp.com web.telegram.org web.telegram.me webk.telegram.org webz.telegram.org web.wechat.com wx.qq.com web.skype.com teams.microsoft.com teams.live.com teams.cloud.microsoft web.snapchat.com app.slack.com app.element.io app.threema.ch web.viber.com web.groupme.com groupme.com web.line.me'),
      domains('discord.com discordapp.com', /^\/channels\//),
      domains('slack.com', /^\/(?:archives|client|messages)\//),
      sites(googleService('voice')),
      sites(googleService('chat')),
      sites(googleService('messages')),
      domains(twitter, /^\/(?:messages|i\/(?:chat|messages|direct_messages)|chat)(?:[/?#]|$)/i),
      domains(facebook, /^\/(?:messages|messaging|inbox|latest\/inbox|ajax\/mercury)(?:[/?#]|$)/i),
      domains(instagram, /^\/direct(?:[/?#]|$)/i),
      domains('tiktok.com threads.com threads.net', /^\/(?:messages|inbox|direct|chat)(?:[/?#]|$)/i),
      domains('linkedin.com', /^\/(?:messaging|sales\/inbox|talent\/inbox)(?:[/?#]|$)/),
      domains('reddit.com', /^\/(?:message|chat|mail|notifications|mod\/[^/]+\/mail)(?:[/?#]|$)/),
      sites('chat.reddit.com mod.reddit.com messages.yahoo.com im.qq.com'),
      domains('bsky.app', /^\/messages(?:[/?#]|$)/),
      domains('vk.com vk.ru', /^\/(?:im|mail|gim)(?:[/?#]|$)/),
      domains('tumblr.com', /^\/(?:messaging|inbox|chat)(?:[/?#]|$)/),
      domains('pinterest.com quora.com weibo.com zhihu.com', /^\/(?:messages|inbox|direct|chat)(?:[/?#]|$)/),
      domains('icloud.com icloud.com.cn', /^\/messages(?:[/?#]|$)/),
      sites(mastodon, /^\/(?:web\/)?(?:conversations|direct|timelines\/direct)(?:[/?#]|$)/),
      sites(discourse, /^\/u\/[^/]+\/messages(?:[/?#]|$)/),
      sites(lemmy, /^\/(?:inbox|create_private_message)(?:[/?#]|$)/),
    ],
  },
  email: {
    title: 'Email & inboxes',
    rules: [
      domains(`outlook.com outlook.live.com outlook.office.com outlook.office365.com
        outlook.cloud.microsoft outlook.office.de outlook.office365.us outlook.office365.cn outlook.partner.microsoftonline.cn
        hotmail.com mail.yahoo.com mail.yahoo.co.jp mail.proton.me mail.protonmail.com app.tuta.com mail.tutanota.com
        app.fastmail.com mail.aol.com mail.zoho.com mail.zoho.eu mail.zoho.in mail.zoho.com.au mail.zoho.jp
        mail.yandex.ru mail.yandex.com mail.yandex.kz mail.yandex.by mail.ru e.mail.ru mail.qq.com mail.163.com
        mail.126.com mail.naver.com mail.daum.net mail.sina.com.cn mail.sohu.com gmx.net gmx.com gmx.de
        mail.com webmail.posteo.de mailbox.org mailfence.com hey.com app.superhuman.com webmail.migadu.com
        mail.riseup.net mail.orange.fr mail.free.fr mail.yahoo.co.uk webmail.o2.pl poczta.wp.pl poczta.onet.pl`),
      sites(webmail.filter(host => host !== 'mail.google.com')),
      domains('icloud.com icloud.com.cn', /^\/mail(?:[/?#]|$)/),
    ],
  },
  documents: {
    title: 'Office documents',
    rules: [
      ...['docs', 'sheets', 'slides', 'forms'].map(service => sites(googleService(service))),
      domains(`docs.googleusercontent.com forms.gle office.com office365.com office.net microsoft365.com
        word.cloud.microsoft excel.cloud.microsoft powerpoint.cloud.microsoft onenote.cloud.microsoft
        loop.cloud.microsoft forms.cloud.microsoft office.live.com onenote.com forms.office.com
        sharepoint.com sharepoint.us sharepoint.de sharepoint.cn sharepoint-mil.us officeapps.live.com
        docs.live.net docs.zoho.com writer.zoho.com sheet.zoho.com show.zoho.com writer.zoho.eu
        sheet.zoho.eu docs.qq.com kdocs.cn docs.wps.com office.wps.com wps.cn feishu.cn larksuite.com
        notion.so notion.site coda.io airtable.com quip.com paper.dropbox.com dropboxpaper.com
        docs.dropbox.com docs.onlyoffice.com overleaf.com etherpad.org cryptpad.fr hackmd.io hedgedoc.org
        miro.com figma.com canva.com lucid.app docs.yandex.ru`),
      domains('icloud.com icloud.com.cn', /^\/(?:pages|numbers|keynote)(?:[/?#]|$)/),
      domains('atlassian.net', /^\/wiki\//),
    ],
  },
  government: {
    title: 'Government services',
    rules: [
      // Match public-sector namespaces at DNS label boundaries, including
      // regions using gob, gouv, gv, go and govt instead of gov.
      domains(`gov mil gov.uk gov.au gov.br gc.ca canada.ca gov.in nic.in gov.cn gov.hk gov.tw go.jp go.kr
        gov.sg gov.my gov.ph gov.vn go.th go.id gov.pk govt.nz gov.za gov.il gov.ie gouv.fr gouvernement.fr
        service-public.fr service-public.gouv.fr gob.es administracion.gob.es gov.pt gov.it gov.pl gov.gr
        gov.tr gov.ro gov.ua gov.rs gov.cz gov.hu gov.cy gov.hr gov.si gv.at bund.de bundesregierung.de
        verwaltung.bund.de bundestag.de admin.ch ch.ch overheid.nl rijksoverheid.nl belgium.be fgov.be
        sverige.se regeringen.se regjeringen.no borger.dk suomi.fi eesti.ee europa.eu gov.scot llyw.cymru
        gob.mx gob.ar argentina.gob.ar gob.cl gob.pe gov.co gob.ec gob.ve gub.uy gob.bo
        gob.do gob.gt gob.hn gob.pa gob.sv gob.ni gob.cu gob.cr go.cr gov.py gov.pr gov.tt gov.bs
        gov.ae gov.sa gov.qa gov.om gov.bh gov.kw gov.jo gov.lb gov.eg gov.ma gov.dz gov.tn gov.ng
        go.ke gov.gh go.tz go.ug gov.zm gov.zw gov.rw gov.et gouv.ci gouv.sn gouv.ml gov.bw
        gov.ac gov.af gov.al gov.ao gv.ao gov.ar gov.as gov.az gov.ba gov.bb gov.bd gov.bf gov.bm gov.bn
        gov.bt gov.by gov.bz gov.cd go.ci gov.cl gov.cx gov.dm gov.do gov.ec gov.ee gov.fj gov.gd gov.ge
        gov.gi gov.gn gov.gu gov.gy gouv.ht gov.io gov.iq gov.ir gov.kg gov.kh gov.ki gov.km gouv.km
        gov.kn gov.kp gov.kz gov.la gov.lc gov.lk gov.lr gov.ls gov.lt gov.lv gov.ly gov.me gov.mg
        gov.mk gov.ml gov.mn gov.mo gov.mr gov.ms gov.mu gov.mv gov.mw gov.mz gov.na gov.nr gob.pk
        gov.pn gov.ps gov.pw gov.ru gov.sb gov.sc gov.sd gov.sh gov.sl gov.so gov.ss gov.sx gov.sy
        gov.tj gov.tl gov.tm gov.to gov.ug gov.vc gov.ve gov.ws gov.ye
        my.gov.au mygov.in gov.bc.ca ontario.ca quebec.ca alberta.ca gov.wales nidirect.gov.uk
        state.ca.us state.ny.us state.tx.us state.fl.us state.ma.us state.nj.us state.pa.us
        mass.gov myflorida.com flhsmv.gov dmvnow.com expresslane.org ilsos.gov ncdot.gov ohiobmv.gov
        azmvdnow.gov dps.texas.gov texas.gov michigan.gov colorado.gov georgia.gov service.nsw.gov.au
        vicroads.vic.gov.au nzta.govt.nz saaq.gouv.qc.ca dvla.gov.uk
        irs.gov ssa.gov healthcare.gov tax.service.gov.uk impots.gouv.fr elster.de belastingdienst.nl
        incometax.gov.in ato.gov.au ird.govt.nz cra-arc.gc.ca revenue.ie
        uscis.gov travel.state.gov ceac.state.gov cbp.gov ustraveldocs.com usvisascheduling.com
        ais.usvisa-info.com vfsglobal.com vfsglobal.co.uk tlscontact.com blsinternational.com
        immigration.govt.nz cic.gc.ca homeaffairs.gov.au indianvisaonline.gov.in login.gov id.me`),
    ],
  },
  personal: {
    title: 'ID, benefits & visas',
    rules: [domains(`login.gov id.me ssa.gov healthcare.gov studentaid.gov benefits.gov irs.gov uscis.gov
      my.uscis.gov ceac.state.gov cbp.gov ustraveldocs.com usvisascheduling.com ais.usvisa-info.com
      vfsglobal.com vfsglobal.co.uk tlscontact.com blsinternational.com cic.gc.ca indianvisaonline.gov.in
      immigration.govt.nz immi.homeaffairs.gov.au visa.vfsglobal.com visas-immigration.service.gov.uk
      dmv.ca.gov dmv.ny.gov dmvnow.com flhsmv.gov azmvdnow.gov dps.texas.gov txdmv.gov ilsos.gov
      dmv.nv.gov ohiobmv.gov dmv.pa.gov njmvc.gov dvla.gov.uk nzta.govt.nz vicroads.vic.gov.au
      saaq.gouv.qc.ca service.nsw.gov.au my.gov.au mygov.in service-public.fr login.service.gov.uk
      franceconnect.gouv.fr digid.nl mitid.dk singpass.gov.sg uidai.gov.in myhealth.va.gov`),
      anywhere(/\/(?:dmv|drivers?[-_]?licen[cs]e|passport[-_]?application|visa[-_]?application|tax[-_]?return)(?:[/?#]|$)/i)],
  },
  payroll: {
    title: 'HR, payroll & taxes',
    rules: [domains(`workday.com myworkday.com myworkdayjobs.com workdayjobs.com adp.com paychex.com gusto.com
      bamboohr.com rippling.com paylocity.com paycom.com paycomonline.net ukg.com ultipro.com ultipro.ca
      dayforcehcm.com dayforce.com ceridian.com kronos.net kronos.com paycor.com trinet.com zenefits.com
      hibob.com namely.com deel.com remote.com justworks.com onpay.com peoplehr.net personio.de personio.com
      factorialhr.com greythr.com keka.com darwinbox.in zohopeople.com people.zoho.com successfactors.com
      successfactors.eu hcm.oraclecloud.com
      wexinc.com healthequity.com benefitsolver.com alight.com netbenefits.com computershare.com
      etrade.com shareworks.com turbotax.intuit.com quickbooks.intuit.com hrblock.com freetaxusa.com
      taxact.com taxslayer.com wealthsimple.com taxfix.de elster.de irs.gov tax.service.gov.uk
      impots.gouv.fr belastingdienst.nl incometax.gov.in ato.gov.au ird.govt.nz cra-arc.gc.ca revenue.ie`)],
  },
  banking: {
    title: 'Banking & payments',
    rules: [domains(`bank chase.com bankofamerica.com citi.com citibank.com capitalone.com wellsfargo.com
      usbank.com ally.com pnc.com fidelity.com schwab.com vanguard.com americanexpress.com discover.com
      goldmansachs.com marcus.com sofi.com chime.com robinhood.com barclays.co.uk hsbc.co.uk hsbc.com
      hsbc.com.hk natwest.com lloydsbank.com nationwide.co.uk santander.co.uk santander.es bbva.es
      caixabank.es bnpparibas.fr credit-agricole.fr labanquepostale.fr ing.nl abnamro.nl rabobank.nl
      deutsche-bank.de sparkasse.de dkb.de commerzbank.de ing.de ubs.com nordea.com danske-bank.dk
      rbcroyalbank.com td.com scotiabank.com bmo.com cibc.com commbank.com.au westpac.com.au nab.com.au
      anz.com sbi.co.in onlinesbi.sbi hdfcbank.com icicibank.com axisbank.com dbs.com.sg ocbc.com
      uob.com.sg maybank2u.com.my itau.com.br bb.com.br nubank.com.br bradesco.com.br
      paypal.com venmo.com cash.app zellepay.com pay.google.com wallet.google.com applecard.apple.com
      checkout.stripe.com dashboard.stripe.com billing.stripe.com link.com squareup.com klarna.com
      wise.com revolut.com monzo.com n26.com bunq.com coinbase.com kraken.com binance.com blockchain.com`)],
  },
  health: {
    title: 'Health portals',
    rules: [domains(`mychart.com mychart.org followmyhealth.com myhealthonline.sutterhealth.org
      patientportal.com patientaccess.com athenahealth.com healow.com myhealthrecord.com kp.org myhealth.va.gov
      patientgateway.massgeneralbrigham.org mychart.clevelandclinic.org mychart.stanfordhealthcare.org
      mychart.ucsfhealth.org mychart.nyulmc.org mychart.hopkinsmedicine.org myhealthatvanderbilt.com
      mychart.mountsinai.org patient.labcorp.com myquest.questdiagnostics.com care.cvs.com
      express-scripts.com optumrx.com aetna.com cigna.com uhc.com anthem.com bcbs.com humana.com
      patients.mayoclinic.org nhsapp.service.nhs.uk access.login.nhs.uk doctolib.fr doctolib.de
      ameli.fr tk.de aok.de myhealthrecord.gov.au healthengine.com.au practo.com apollo247.com`),
      anywhere(/\/(?:mychart|patient[-_]?portal|medical[-_]?records|test[-_]?results|prescriptions)(?:[/?#]|$)/i)],
  },
  cloud: {
    title: 'Cloud storage',
    rules: [
      sites(googleService('drive')), sites(googleService('photos')),
      domains(`drive.usercontent.google.com dropbox.com dropboxusercontent.com box.com box.net onedrive.com
        onedrive.live.com 1drv.ms sharepoint.com sharepoint.cn sharepoint.us icloud.com icloud.com.cn
        mega.nz mega.io pcloud.com sync.com drive.proton.me drive.protonmail.com tresorit.com
        disk.yandex.com disk.yandex.ru cloud.mail.ru pan.baidu.com wetransfer.com transfernow.net
        mediafire.com filen.io idrive.com backblaze.com amazonphotos.com photos.amazon.com`),
    ],
  },
  calendar: {
    title: 'Calendars & meetings',
    rules: [sites(googleService('calendar')), sites(googleService('meet')),
      domains('calendar.yahoo.com calendar.proton.me calendar.zoho.com meet.jit.si'),
      domains('zoom.us zoom.com webex.com', /^\/(?:j|s|wc|meeting|rec|join|meet)\//),
      domains('icloud.com icloud.com.cn', /^\/calendar(?:[/?#]|$)/)],
  },
  accounts: {
    title: 'Accounts & passwords',
    rules: [
      sites('github.com', /^\/(?:settings|sessions|notifications|account|password_reset|orgs\/[^/]+\/settings|[^/]+\/[^/]+\/settings)(?:[/?#]|$)/),
      sites('news.ycombinator.com', /^\/(?:changepw|forgot|submit|logout)(?:[/?#]|$)/),
      domains('archive.org', /^\/(?:account|upload|edit|manage|services\/signin)(?:[/?#]|$)/),
      domains('wikipedia.org', /^\/wiki\/Special:(?:UserLogin|UserLogout|CreateAccount|Preferences|ChangeCredentials)/i),
      sites(googleService('accounts')), sites(googleService('passwords')),
      domains(`account.microsoft.com login.microsoftonline.com login.microsoftonline.us login.live.com
        account.apple.com appleid.apple.com idmsa.apple.com account.proton.me id.atlassian.com
        accountscenter.meta.com accountscenter.instagram.com accountscenter.facebook.com
        okta.com okta-emea.com auth0.com duo.com duosecurity.com onelogin.com pingidentity.com
        1password.com 1password.eu 1password.ca bitwarden.com bitwarden.eu lastpass.com
        dashlane.com keepersecurity.com pass.proton.me protonpass.com nordpass.com`),
    ],
  },
  ai: {
    title: 'AI chats',
    rules: [domains(`chatgpt.com chat.openai.com claude.ai gemini.google.com aistudio.google.com
      copilot.microsoft.com perplexity.ai grok.com poe.com chat.mistral.ai chat.deepseek.com
      chat.qwen.ai chat.z.ai kimi.com character.ai notebooklm.google.com meta.ai huggingchat.com`),
      domains('x.com', /^\/i\/grok(?:[/?#]|$)/)],
  },
  nsfw: {
    title: 'NSFW',
    rules: [domains(nsfw)],
  },
  news: {
    title: 'News & magazines',
    rules: [domains(`reuters.com apnews.com bbc.com bbc.co.uk npr.org pbs.org nytimes.com washingtonpost.com
      theguardian.com ft.com wsj.com economist.com bloomberg.com aljazeera.com cnn.com nbcnews.com
      cbsnews.com abcnews.go.com politico.com axios.com vox.com propublica.org theatlantic.com
      newyorker.com time.com wired.com arstechnica.com theverge.com techcrunch.com 404media.co
      theregister.com nature.com science.org scientificamerican.com nationalgeographic.com
      cbc.ca theglobeandmail.com abc.net.au smh.com.au rnz.co.nz independent.co.uk telegraph.co.uk
      spiegel.de zeit.de tagesschau.de dw.com lemonde.fr lefigaro.fr france24.com elpais.com
      elmundo.es repubblica.it corriere.it nos.nl publico.pt folha.uol.com.br globo.com
      lanacion.com.ar clarin.com thehindu.com indianexpress.com timesofindia.indiatimes.com
      straitstimes.com scmp.com nikkei.com asahi.com nhk.or.jp japantimes.co.jp koreaherald.com
      news.ycombinator.com slashdot.org techmeme.com`)],
  },
  docs: {
    title: 'Developer documentation',
    rules: [domains(`developer.mozilla.org docs.python.org docs.rs doc.rust-lang.org go.dev devdocs.io
      developer.apple.com developer.android.com developer.chrome.com developers.google.com
      learn.microsoft.com docs.github.com docs.gitlab.com docs.docker.com kubernetes.io
      docs.aws.amazon.com cloud.google.com docs.oracle.com man7.org manpages.debian.org
      wiki.archlinux.org readthedocs.io readthedocs.org docs.djangoproject.com flask.palletsprojects.com
      fastapi.tiangolo.com docs.pydantic.dev numpy.org pandas.pydata.org pytorch.org tensorflow.org
      react.dev vuejs.org angular.dev svelte.dev nodejs.org typescriptlang.org nextjs.org
      postgresql.org sqlite.org docs.mongodb.com redis.io ruby-doc.org php.net docs.julialang.org
      docs.astro.build vite.dev wxt.dev docs.archivebox.io`)],
  },
  code: {
    title: 'Code & issues',
    rules: [
      domains('github.com codeberg.org gitea.com bitbucket.org', /^\/(?!settings\/|orgs\/|users\/|notifications\/|account\/)[\w.-]+\/[\w.-]+\/(?:issues|pulls?|pull-requests|discussions|src|blob|tree|releases|commits?|wiki)(?:[/?#]|$)/),
      domains('gitlab.com', /^\/.+\/-\/(?:issues|merge_requests|blob|tree|releases|commits?|wikis)\//),
      sites('gist.github.com', /^\/[\w-]+\/[a-f0-9]+/),
      domains('pypi.org', /^\/project\//), domains('npmjs.com', /^\/package\//),
      domains('crates.io', /^\/crates\//), domains('pkg.go.dev rubygems.org sourceforge.net'),
    ],
  },
  videos: {
    title: 'Videos & livestreams',
    rules: [
      domains('youtube.com youtube-nocookie.com', /^\/(?:watch\?|shorts\/|live\/|embed\/|playlist\?)/),
      domains('youtu.be', /^\/[\w-]+/), domains('vimeo.com', /^\/(?:video\/)?\d+/),
      domains('twitch.tv', /^\/(?:videos\/\d+|[^/]+\/clip\/|[\w]+\/?(?:[?#]|$))/),
      domains('dailymotion.com bilibili.com', /^\/video\//), domains('tiktok.com', /^\/@[^/]+\/video\//),
      domains('odysee.com rumble.com ted.com', /^\/(?:@|v\w+-|talks\/)/),
    ],
  },
  reference: {
    title: 'Encyclopedias & dictionaries',
    rules: [domains(`wikipedia.org wiktionary.org wikisource.org wikibooks.org wikiquote.org wikivoyage.org
      wikidata.org commons.wikimedia.org britannica.com encyclopedia.com scholarpedia.org plato.stanford.edu
      iep.utm.edu mathworld.wolfram.com merriam-webster.com dictionary.com thesaurus.com etymonline.com
      dictionary.cambridge.org oxfordlearnersdictionaries.com collinsdictionary.com wordreference.com
      duden.de larousse.fr rae.es weblio.jp baike.baidu.com`)],
  },
  recipes: {
    title: 'Recipes',
    rules: [domains(`allrecipes.com seriouseats.com simplyrecipes.com foodnetwork.com food.com
      cooking.nytimes.com bbcgoodfood.com bonappetit.com epicurious.com thekitchn.com kingarthurbaking.com
      smittenkitchen.com budgetbytes.com cookieandkate.com minimalistbaker.com recipetineats.com
      sallysbakingaddiction.com justonecookbook.com cookpad.com chefkoch.de marmiton.org
      giallozafferano.it taste.com.au indianhealthyrecipes.com thewoksoflife.com`)],
  },
  shopping: {
    title: 'Shopping & orders',
    rules: [domains(`amazon.com amazon.ca amazon.com.mx amazon.com.br amazon.co.uk amazon.de amazon.es amazon.fr
      amazon.it amazon.nl amazon.pl amazon.se amazon.com.be amazon.ie amazon.co.jp amazon.in amazon.com.au
      amazon.sg amazon.ae amazon.sa amazon.eg amazon.com.tr amazon.co.za ebay.com ebay.de ebay.co.uk
      ebay.com.au ebay.ca ebay.it ebay.es ebay.fr etsy.com aliexpress.com walmart.com bestbuy.com target.com
      costco.com homedepot.com ikea.com wayfair.com shop.app myshopify.com temu.com shopee.com
      flipkart.com rakuten.co.jp mercadolibre.com mercadolivre.com.br taobao.com jd.com tmall.com`)],
  },
} as const;

export type UrlPreset = keyof typeof urlPresets;

// A missing preference means first use or an upgrade. An explicit empty
// array means the user turned every category off and must remain empty.
export const defaultInclusions: UrlPreset[] = ['wikipedia', 'github', 'hackerNews', 'archive'];
export const defaultExclusions: UrlPreset[] = [
  'login', 'passwords', 'gmail', 'email', 'messages', 'banking', 'checkout', 'nsfw', 'accounts', 'health',
  'personal', 'payroll', 'documents', 'cloud', 'calendar', 'ai',
];

export function presetTitle(key: UrlPreset) {
  const title = urlPresets[key].title;
  return title === 'Wikipedia' || title === 'GitHub' || title === 'Hacker News' || title === 'Internet Archive'
    || title === 'Gmail' || title === 'NSFW' ? title : t(title);
}

export function matchesUrlPreset(url: string, selected: readonly UrlPreset[]) {
  return !matchingUrlPresets(url, selected).next().done;
}

// Automatic saves stop after the first match. Manual confirmations need
// every matching name, but should parse and hash each hostname only once.
export function* matchingUrlPresets(url: string, selected: readonly UrlPreset[]) {
  if (!selected.length) return;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
  let host = parsed.hostname.replace(/\.$/, '');
  const dot = host.indexOf('.');
  if (dot > 0 && googleDomains.has(host.slice(dot + 1))) host = googleService(host.slice(0, dot));
  const route = parsed.pathname + parsed.search + parsed.hash;
  // Walk only this hostname's suffixes. Even the largest presets require
  // a handful of Set lookups, independent of the number of sites listed.
  const suffixes = [host];
  for (let i = host.indexOf('.'); i !== -1; i = host.indexOf('.', i + 1)) suffixes.push(host.slice(i + 1));
  // Only hash candidates for selected rules that need them. Reuse digests
  // across presets for this URL without keeping a history of visited hosts.
  const hashes: string[] = [];
  for (const key of selected) {
    if (urlPresets[key].rules.some(rule => {
      function matches(suffix: string, index: number) {
        // A digest in the list is never itself a literal hostname.
        if (rule.hosts.has(suffix) && !isHostHash(suffix)) return true;
        return rule.hasHashes && rule.hosts.has(hashes[index] ??= hashHostname(suffix));
      }
      const hostMatches = !rule.hosts.size || (rule.subdomains ? suffixes.some(matches) : matches(host, 0));
      return hostMatches && (!rule.route || rule.route.test(route));
    })) yield key;
  }
}
