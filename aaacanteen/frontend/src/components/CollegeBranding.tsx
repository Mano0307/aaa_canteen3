import { useEffect, useState } from 'react';
import { imgUrl } from '../api';

export const AAA_COLLEGE_NAME = 'AAA College of Engineering and Technology';
export const AAA_COLLEGE_FULL_HEADER = 'AAA College of Engineering and Technology (AAACET)';
export const AAA_COLLEGE_ADDRESS = 'Kamarajar Educational Road, Amathur, Sivakasi – 626 005, Tamil Nadu.';
export const AAA_COLLEGE_EMAIL = 'enquiry@aaacet.ac.in';
export const AAA_COLLEGE_PHONES = ['04562-251111', '18004258807'] as const;
export const AAA_COLLEGE_LOGO = '/assets/college/aaacet-logo.png';
export const AAA_COLLEGE_BUILDING = '/assets/college/aaacet-header-background.webp';

export interface CollegeBrandingInfo {
  name: string;
  headerName: string;
  code: string;
  address: string;
  logoUrl: string;
  buildingUrl: string;
  email: string;
  phones: readonly string[];
  socialLinks: { label: string; url: string; kind: 'facebook' | 'instagram' | 'linkedin' | 'youtube' | 'web' }[];
  isAAA: boolean;
}

export function resolveCollegeBranding(college?: any): CollegeBrandingInfo {
  const isAAA = !college || college.code === 'AAACET' || college.name === AAA_COLLEGE_NAME;
  const rawAddress = typeof college?.address === 'string' ? college.address.trim() : '';
  const address = rawAddress && rawAddress !== 'AAA Educational Campus'
    ? rawAddress
    : isAAA
      ? AAA_COLLEGE_ADDRESS
      : '';
  const rawLogo = typeof college?.logoUrl === 'string' ? college.logoUrl.trim() : '';
  const logoUrl = rawLogo && rawLogo !== '/assets/college/aaa-college-logo.png'
    ? imgUrl(rawLogo)
    : isAAA
      ? AAA_COLLEGE_LOGO
      : '';
  const buildingUrl = college?.bannerUrl
    ? imgUrl(college.bannerUrl)
    : isAAA
      ? AAA_COLLEGE_BUILDING
      : '';
  const name = college?.name || AAA_COLLEGE_NAME;
  const headerName = isAAA && !name.includes('(AAACET)') ? `${name} (AAACET)` : name;

  return {
    name,
    headerName,
    code: college?.code || 'AAACET',
    address,
    logoUrl,
    buildingUrl,
    email: college?.email || (isAAA ? AAA_COLLEGE_EMAIL : ''),
    phones: Array.isArray(college?.phones) && college.phones.length ? college.phones : (isAAA ? AAA_COLLEGE_PHONES : []),
    socialLinks: Array.isArray(college?.socialLinks) ? college.socialLinks.filter((s: any) => s?.url) : [],
    isAAA,
  };
}

export function AAACETLogo({
  college,
  size = 'md',
  className = '',
}: {
  college?: any;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const info = resolveCollegeBranding(college);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [info.logoUrl]);

  const showImg = !!info.logoUrl && !failed;

  return (
    <span className={`college-crest college-crest--${size} ${showImg ? 'has-img' : 'no-img'} ${className}`.trim()}>
      {showImg ? (
        <img
          src={info.logoUrl}
          alt={`${info.name} official emblem`}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="college-crest__code" aria-label={info.name}>
          {info.code.slice(0, 5)}
        </span>
      )}
    </span>
  );
}

export const CollegeLogo = AAACETLogo;

export function CollegeBranding({
  college,
  size = 'md',
  showAddress = true,
  useHeaderName = false,
  subtitle,
  inverse = false,
  className = '',
}: {
  college?: any;
  size?: 'sm' | 'md' | 'lg';
  showAddress?: boolean;
  useHeaderName?: boolean;
  subtitle?: string;
  inverse?: boolean;
  className?: string;
}) {
  const info = resolveCollegeBranding(college);
  return (
    <div className={`college-branding college-branding--${size} ${inverse ? 'is-inverse' : ''} ${className}`.trim()}>
      <AAACETLogo college={college} size={size} />
      <div className="college-branding__text">
        <div className="college-branding__name">{useHeaderName ? info.headerName : info.name}</div>
        {subtitle && <div className="college-branding__sub">{subtitle}</div>}
        {showAddress && info.address && <div className="college-branding__addr">{info.address}</div>}
      </div>
    </div>
  );
}
